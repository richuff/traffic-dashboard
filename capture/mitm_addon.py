# mitmproxy addon：把解密后的 HTTP 请求/响应摘要与正文回传给流量转发台。
# 由服务端在启动抓包时通过环境变量 TL_FLOW_ENDPOINT / TL_BODY_ENDPOINT / TL_CAPTURE_TOKEN 配置。
# 摘要正文最多 8 KB；超过 8 KB 且不超过 2 MB 的正文会单独上传，供下载完整内容。
# 支持：HTTP(S) 请求/响应、WebSocket 帧（逐条）、SSE 流式响应、按 charset 解码文本。

import base64
import ctypes
import json
import os
import re
import socket
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
import urllib.request
from ctypes import wintypes

from mitmproxy import http

TARGET = os.environ.get("TL_FLOW_ENDPOINT", "http://127.0.0.1:7900/api/capture/flow")
BODY_TARGET = os.environ.get("TL_BODY_ENDPOINT", "")
TOKEN = os.environ.get("TL_CAPTURE_TOKEN", "")
MAX_PREVIEW = 8192
MAX_FULL = 2 * 1024 * 1024
MAX_WS_MESSAGES = 1000  # 每条 WebSocket 连接最多记录的消息数，防止刷屏

# ── Windows 进程归因（按客户端本地端口反查 PID / 进程路径） ──

_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_iphlpapi = ctypes.WinDLL("iphlpapi")
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
AF_INET = 2
AF_INET6 = 23
TCP_TABLE_OWNER_PID_ALL = 5


class _MIB_TCPROW_OWNER_PID(ctypes.Structure):
    _fields_ = [
        ("dwState", wintypes.DWORD),
        ("dwLocalAddr", wintypes.DWORD),
        ("dwLocalPort", wintypes.DWORD),
        ("dwRemoteAddr", wintypes.DWORD),
        ("dwRemotePort", wintypes.DWORD),
        ("dwOwningPid", wintypes.DWORD),
    ]


class _MIB_TCP6ROW_OWNER_PID(ctypes.Structure):
    _fields_ = [
        ("ucLocalAddr", ctypes.c_ubyte * 16),
        ("dwLocalScopeId", wintypes.DWORD),
        ("dwLocalPort", wintypes.DWORD),
        ("ucRemoteAddr", ctypes.c_ubyte * 16),
        ("dwRemoteScopeId", wintypes.DWORD),
        ("dwRemotePort", wintypes.DWORD),
        ("dwState", wintypes.DWORD),
        ("dwOwningPid", wintypes.DWORD),
    ]


_iphlpapi.GetExtendedTcpTable.argtypes = [
    ctypes.c_void_p, ctypes.POINTER(wintypes.DWORD), wintypes.BOOL,
    wintypes.ULONG, ctypes.c_int, wintypes.ULONG,
]
_iphlpapi.GetExtendedTcpTable.restype = wintypes.DWORD
_kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
_kernel32.OpenProcess.restype = wintypes.HANDLE
_kernel32.QueryFullProcessImageNameW.argtypes = [
    wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD),
]
_kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
_kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

_proc_cache = {}
_proc_cache_lock = threading.Lock()
_PROC_CACHE_TTL = 30.0
_PROC_CACHE_MAX = 512
_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="tl-capture")


def _pid_for_port_family(port, family, row_cls):
    size = wintypes.DWORD(0)
    if _iphlpapi.GetExtendedTcpTable(None, ctypes.byref(size), False, family, TCP_TABLE_OWNER_PID_ALL, 0) != 122:
        return 0
    buf = ctypes.create_string_buffer(size.value)
    if _iphlpapi.GetExtendedTcpTable(buf, ctypes.byref(size), False, family, TCP_TABLE_OWNER_PID_ALL, 0) != 0:
        return 0
    count = ctypes.cast(buf, ctypes.POINTER(wintypes.DWORD)).contents.value
    rows = ctypes.cast(ctypes.byref(buf, 4), ctypes.POINTER(row_cls * count)).contents
    for row in rows:
        if socket.ntohs(row.dwLocalPort & 0xFFFF) == port:
            return int(row.dwOwningPid)
    return 0


def _pid_for_port(port):
    pid = _pid_for_port_family(port, AF_INET, _MIB_TCPROW_OWNER_PID)
    if pid:
        return pid
    return _pid_for_port_family(port, AF_INET6, _MIB_TCP6ROW_OWNER_PID)


def _proc_info(pid):
    if not pid:
        return "", ""
    now = time.monotonic()
    with _proc_cache_lock:
        cached = _proc_cache.get(pid)
        if cached and now - cached[2] < _PROC_CACHE_TTL:
            return cached[0], cached[1]
    name, path = "", ""
    handle = _kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if handle:
        try:
            buf = ctypes.create_unicode_buffer(1024)
            size = wintypes.DWORD(1024)
            if _kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
                path = buf.value
                name = os.path.basename(path)
        finally:
            _kernel32.CloseHandle(handle)
    with _proc_cache_lock:
        if len(_proc_cache) >= _PROC_CACHE_MAX:
            expired = [k for k, v in _proc_cache.items() if now - v[2] >= _PROC_CACHE_TTL]
            for k in expired:
                _proc_cache.pop(k, None)
            if len(_proc_cache) >= _PROC_CACHE_MAX:
                _proc_cache.clear()
        _proc_cache[pid] = (name, path, now)
    return name, path


def _attach_process(payload, flow):
    try:
        peer = flow.client_conn.peername
        if peer and peer[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            pid = _pid_for_port(int(peer[1]))
            name, path = _proc_info(pid)
            payload["proc"] = name
            payload["procPath"] = path
    except Exception:
        pass


def request(flow: http.HTTPFlow) -> None:
    """请求阶段连接一定还在，此时反查进程最可靠，结果挂到 flow.metadata。"""
    try:
        peer = flow.client_conn.peername
        if peer and peer[0] in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
            pid = _pid_for_port(int(peer[1]))
            name, path = _proc_info(pid)
            if name:
                flow.metadata["tl_proc"] = name
                flow.metadata["tl_proc_path"] = path
    except Exception:
        pass


# ── 正文解码与上传 ──

def _decoded(message):
    """优先取已按 Content-Encoding 解码后的正文，压缩响应才不会变成乱码。"""
    if message is None:
        return b""
    try:
        content = message.content
        if content is not None:
            return content
    except ValueError:
        pass
    return message.raw_content or b""


_CHARSET_RE = re.compile(r'charset\s*=\s*["\']?([\w-]+)', re.I)


def _decode_text(content, content_type):
    """按 Content-Type 里的 charset 解码，GBK/GB2312/GB18030 等中文页面不再乱码。"""
    m = _CHARSET_RE.search(content_type or "")
    charset = (m.group(1) if m else "utf-8").lower()
    if charset in ("utf-8", "utf8"):
        return content.decode("utf-8", "replace")
    try:
        return content.decode(charset, "replace")
    except LookupError:
        return content.decode("utf-8", "replace")


def _preview(content, content_type):
    if not content:
        return {"text": "", "encoding": "text", "truncated": False}
    truncated = len(content) > MAX_PREVIEW
    data = content[:MAX_PREVIEW]
    ctype = (content_type or "").lower()
    textual = (
        not ctype
        or ctype.startswith("text/")
        or "json" in ctype
        or "xml" in ctype
        or "javascript" in ctype
        or "x-www-form-urlencoded" in ctype
        or "graphql" in ctype
        or "event-stream" in ctype
    )
    if textual:
        return {"text": _decode_text(data, content_type), "encoding": "text", "truncated": truncated}
    return {"text": base64.b64encode(data).decode("ascii"), "encoding": "base64", "truncated": truncated}


def _headers():
    return {"Content-Type": "application/octet-stream", "X-Capture-Token": TOKEN}


def _post_body(flow_id, kind, data):
    if not BODY_TARGET or not data or len(data) <= MAX_PREVIEW or len(data) > MAX_FULL:
        return
    try:
        url = BODY_TARGET + "?id=" + urllib.parse.quote(flow_id) + "&kind=" + kind
        req = urllib.request.Request(url, data=data, headers=_headers())
        urllib.request.urlopen(req, timeout=5).read()
    except Exception:
        pass


def _post(payload):
    try:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(
            TARGET, data=body,
            headers={"Content-Type": "application/json", "X-Capture-Token": TOKEN},
        )
        urllib.request.urlopen(req, timeout=2).read()
    except Exception:
        pass


def _handle(payload):
    req_full = payload.pop("_reqFull", b"")
    resp_full = payload.pop("_respFull", b"")
    if req_full:
        _post_body(payload["id"], "req", req_full)
    if resp_full:
        _post_body(payload["id"], "resp", resp_full)
    _post(payload)


def _is_self(req):
    return req.pretty_host in ("127.0.0.1", "localhost") and req.path.startswith("/api/capture")


def response(flow: http.HTTPFlow) -> None:
    req = flow.request
    if _is_self(req):
        return

    resp = flow.response
    req_type = req.headers.get("content-type", "")
    resp_type = (resp.headers.get("content-type", "") if resp else "")
    req_decoded = _decoded(req)
    resp_decoded = _decoded(resp)
    peer = flow.client_conn.peername
    is_sse = "text/event-stream" in resp_type.lower()

    payload = {
        "id": flow.id,
        "ts": int((req.timestamp_start or 0) * 1000),
        "method": req.method,
        "scheme": req.scheme,
        "host": req.pretty_host,
        "port": req.port,
        "path": req.path,
        "url": req.pretty_url,
        "status": resp.status_code if resp else 0,
        "contentType": resp_type,
        "reqSize": len(req.raw_content or b""),
        "respSize": len(resp.raw_content or b"") if resp else 0,
        "duration": max(0.0, resp.timestamp_end - req.timestamp_start) if (resp and resp.timestamp_end and req.timestamp_start) else 0,
        "client": "%s:%s" % peer if peer else "",
        "reqHeaders": dict(req.headers),
        "respHeaders": dict(resp.headers) if resp else {},
        "reqBody": _preview(req_decoded, req_type),
        "respBody": _preview(resp_decoded, resp_type),
        "reqBodyFull": bool(MAX_PREVIEW < len(req_decoded) <= MAX_FULL),
        "respBodyFull": bool(MAX_PREVIEW < len(resp_decoded) <= MAX_FULL),
        "_reqFull": req_decoded if MAX_PREVIEW < len(req_decoded) <= MAX_FULL else b"",
        "_respFull": resp_decoded if MAX_PREVIEW < len(resp_decoded) <= MAX_FULL else b"",
        "wsKind": "SSE" if is_sse else "",
        "wsDirection": "",
        "wsOpcode": 0,
    }
    payload["proc"] = flow.metadata.get("tl_proc", "")
    payload["procPath"] = flow.metadata.get("tl_proc_path", "")
    if not payload["proc"]:
        _attach_process(payload, flow)
    _executor.submit(_handle, payload)


def websocket_message(flow: http.HTTPFlow) -> None:
    """每条 WebSocket 帧作为一条独立记录入库，可以在列表里按 WS 方法筛选。"""
    if not flow.websocket or not flow.websocket.messages:
        return
    req = flow.request
    if _is_self(req):
        return
    msg = flow.websocket.messages[-1]
    n = flow.metadata.get("tl_ws_seq", 0) + 1
    flow.metadata["tl_ws_seq"] = n
    if n > MAX_WS_MESSAGES:
        return
    try:
        is_text = bool(msg.is_text)
        raw = msg.content or b""
        text = msg.text if is_text else base64.b64encode(raw).decode("ascii")
    except Exception:
        is_text, raw, text = False, b"", ""
    truncated = len(text) > MAX_PREVIEW
    peer = flow.client_conn.peername
    scheme = "wss" if req.scheme == "https" else "ws"
    payload = {
        "id": "%s-ws-%d" % (flow.id, n),
        "ts": int((msg.timestamp or 0) * 1000),
        "method": "WS",
        "scheme": scheme,
        "host": req.pretty_host,
        "port": req.port,
        "path": req.path,
        "url": "%s://%s%s" % (scheme, req.pretty_host, req.path),
        "status": 101,
        "contentType": "text/plain; charset=utf-8" if is_text else "application/octet-stream",
        "reqSize": 0,
        "respSize": len(raw),
        "duration": 0,
        "client": "%s:%s" % peer if peer else "",
        "reqHeaders": dict(req.headers),
        "respHeaders": {},
        "reqBody": {"text": "", "encoding": "text", "truncated": False},
        "respBody": {"text": text[:MAX_PREVIEW], "encoding": "text" if is_text else "base64", "truncated": truncated},
        "reqBodyFull": False,
        "respBodyFull": False,
        "_reqFull": b"",
        "_respFull": b"",
        "wsKind": "WS",
        "wsDirection": "send" if msg.from_client else "recv",
        "wsOpcode": int(getattr(getattr(msg, "type", None), "value", 0) or 0),
        "proc": flow.metadata.get("tl_proc", ""),
        "procPath": flow.metadata.get("tl_proc_path", ""),
    }
    if not payload["proc"]:
        _attach_process(payload, flow)
    _executor.submit(_handle, payload)
