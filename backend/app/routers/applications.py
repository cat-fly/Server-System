"""GPU usage applications: submit, review, cancel and timeline data."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session, joinedload

from .. import gpu_settings, runtime_config
from ..db import get_db
from ..models import GpuApplication, Server, User, iso, utcnow
from ..remote_metrics import hub
from ..security import (
    get_current_user, require_any, require_permission, user_permissions,
)

router = APIRouter(prefix="/api/applications", tags=["applications"])

ACTIVE_STATUSES = ("pending", "approved")

can_apply = require_permission("application.create")
can_review = require_permission("application.review")
can_delete = require_permission("application.delete")
can_view_all = require_permission("application.view.all")


def _parse_dt(value: str) -> datetime:
    text = (value or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="时间不能为空")
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise HTTPException(status_code=400, detail="时间格式不正确，需为 ISO 8601") from None
    if parsed.tzinfo is not None:
        parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    return parsed


def _overlap(a_start: datetime, a_end: datetime, b_start: datetime, b_end: datetime) -> bool:
    return a_start < b_end and b_start < a_end


def _base_query(db: Session):
    return db.query(GpuApplication).options(
        joinedload(GpuApplication.user), joinedload(GpuApplication.reviewer),
        joinedload(GpuApplication.server))


def _server_devices(server_id: int) -> list[dict]:
    try:
        return hub.service(server_id).gpus()
    except Exception:  # noqa: BLE001
        return []


def _require_server(db: Session, server_id: int | None) -> Server:
    if server_id is None:
        raise HTTPException(status_code=400, detail="请选择服务器")
    server = db.get(Server, server_id)
    if server is None:
        raise HTTPException(status_code=404, detail="服务器不存在")
    if not server.enabled:
        raise HTTPException(status_code=400, detail="该服务器已被停用")
    return server


def _allow_multi_server() -> bool:
    """Whether a user may hold reservations on several machines at once."""
    return runtime_config.get_bool("gpu.allow_multi_server", True)


def _allow_multi_gpu() -> bool:
    """Whether a user may hold several reservations on the same machine."""
    return runtime_config.get_bool("gpu.allow_multi_gpu_same_server", False)


def _user_conflict(db: Session, user_id: int, server_id: int | None,
                   start_at: datetime, end_at: datetime,
                   exclude_id: int | None = None) -> GpuApplication | None:
    """A user may hold reservations on several machines, but only one per box."""
    rows = (
        _base_query(db).filter(
            GpuApplication.user_id == user_id,
            GpuApplication.server_id == server_id,
            GpuApplication.status.in_(ACTIVE_STATUSES),
        )
        .all()
    )
    for row in rows:
        if exclude_id and row.id == exclude_id:
            continue
        if _overlap(start_at, end_at, row.start_at, row.end_at):
            return row
    return None


def _gpu_holds(db: Session, user_id: int, server_id: int | None,
               exclude_id: int | None = None) -> dict[int, datetime]:
    """GPUs already requested by this user, with the time they free up.

    One user holds at most one active reservation per GPU, so a second request
    for the same card is rejected until the current one ends.
    """
    now = utcnow()
    query = _base_query(db).filter(
        GpuApplication.user_id == user_id,
        GpuApplication.server_id == server_id,
        GpuApplication.status.in_(ACTIVE_STATUSES),
        GpuApplication.gpu_index.isnot(None),
        GpuApplication.end_at > now,
    )
    if exclude_id:
        query = query.filter(GpuApplication.id != exclude_id)
    holds: dict[int, datetime] = {}
    for row in query.all():
        index = int(row.gpu_index)  # type: ignore[arg-type]
        current = holds.get(index)
        if current is None or row.end_at > current:
            holds[index] = row.end_at
    return holds


def _other_server_block(db: Session, user_id: int,
                        server_id: int | None) -> GpuApplication | None:
    """An application still held on another machine (cross-server limit)."""
    now = utcnow()
    return (
        _base_query(db)
        .filter(GpuApplication.user_id == user_id,
                GpuApplication.server_id.isnot(None),
                GpuApplication.server_id != server_id,
                GpuApplication.status.in_(ACTIVE_STATUSES),
                GpuApplication.end_at > now)
        .order_by(GpuApplication.end_at.desc())
        .first()
    )


def _server_name(row: GpuApplication) -> str:
    return row.server.name if row.server is not None else f"服务器 {row.server_id}"


def _gpu_conflict(db: Session, server_id: int | None, gpu_index: int,
                  start_at: datetime, end_at: datetime,
                  exclude_id: int | None = None) -> GpuApplication | None:
    query = _base_query(db).filter(
        GpuApplication.status == "approved",
        GpuApplication.server_id == server_id,
        GpuApplication.gpu_index == gpu_index,
        GpuApplication.start_at < end_at,
        GpuApplication.end_at > start_at,
    )
    if exclude_id:
        query = query.filter(GpuApplication.id != exclude_id)
    return query.first()


def _available_any_gpu(db: Session, server_id: int | None,
                       start_at: datetime, end_at: datetime,
                       exclude_id: int | None = None) -> bool:
    """True when at least one physical GPU is free for the whole interval."""
    devices = _server_devices(server_id) if server_id is not None else []
    if not devices:
        return True
    busy = set()
    query = _base_query(db).filter(
        GpuApplication.status == "approved",
        GpuApplication.server_id == server_id,
        GpuApplication.gpu_index.isnot(None),
        GpuApplication.start_at < end_at,
        GpuApplication.end_at > start_at,
    )
    if exclude_id:
        query = query.filter(GpuApplication.id != exclude_id)
    for row in query.all():
        busy.add(row.gpu_index)
    return any(device["index"] not in busy for device in devices)


def _blocking_application(db: Session, user_id: int,
                          server_id: int | None) -> GpuApplication | None:
    now = utcnow()
    return (
        _base_query(db)
        .filter(GpuApplication.user_id == user_id,
                GpuApplication.server_id == server_id,
                GpuApplication.status == "approved",
                GpuApplication.end_at > now)
        .order_by(GpuApplication.end_at.desc())
        .first()
    )


def eligibility_payload(db: Session, user: User, server_id: int) -> dict:
    enabled = runtime_config.get_bool("gpu.application_enabled", True)
    max_days = runtime_config.get_int("gpu.application_max_days", 7)
    multi_server = _allow_multi_server()
    multi_gpu = _allow_multi_gpu()

    # The list is also shown in the UI, so it is always returned; it only blocks
    # new applications when several GPUs per server are not allowed.
    pending = (
        _base_query(db)
        .filter(GpuApplication.user_id == user.id,
                GpuApplication.server_id == server_id,
                GpuApplication.status == "pending")
        .order_by(GpuApplication.start_at)
        .all()
    )
    blocking = None if multi_gpu else _blocking_application(db, user.id, server_id)
    other = None if multi_server else _other_server_block(db, user.id, server_id)
    all_devices = _server_devices(server_id)
    devices = gpu_settings.filter_application(server_id, all_devices)
    # With several GPUs per server allowed, each card can only be requested once
    # at a time - GPUs already held by this user are reported for the UI.
    holds = _gpu_holds(db, user.id, server_id) if multi_gpu else {}
    busy = [
        {"index": d["index"], "until": iso(holds[d["index"]])}
        for d in devices if d["index"] in holds
    ]
    all_busy = multi_gpu and bool(devices) and len(busy) >= len(devices)

    can = (enabled and bool(devices) and blocking is None and other is None
           and not all_busy and (multi_gpu or not pending))
    if not enabled:
        reason = "管理员已关闭 GPU 申请"
    elif not devices:
        reason = ("该服务器未检测到可用的 GPU" if not all_devices
                  else "该服务器当前没有开放申请的 GPU")
    elif other is not None:
        reason = (f"已关闭跨服务器同时申请，你在「{_server_name(other)}」上"
                  f"还有未结束的申请（{iso(other.end_at)} 前）")
    elif all_busy:
        reason = "该服务器每张可申请的 GPU 上你都有未结束的申请，结束后才能再次申请"
    elif pending and not multi_gpu:
        reason = "该服务器上你有一条待审核的申请，审核完成前无法再次申请"
    elif blocking is not None:
        reason = "该服务器上的申请尚未到期，到期后才能再次申请"
    else:
        reason = None

    return {
        "serverId": server_id,
        "enabled": enabled,
        "maxDays": max_days,
        "autoApprove": runtime_config.get_bool("gpu.application_auto_approve", False),
        "pageSize": runtime_config.get_int("ui.application_page_size", 10),
        "notice": runtime_config.get_str("ui.gpu_application_notice", ""),
        "allowMultiServer": multi_server,
        "allowMultiGpuSameServer": multi_gpu,
        "canApply": can,
        "reason": reason,
        "nextEligibleAt": iso(blocking.end_at) if blocking else None,
        "gpus": [
            {"index": d["index"], "name": d.get("name"), "uuid": d.get("uuid")}
            for d in devices
        ],
        "busyGpus": busy,
        "pending": [row.to_dict() for row in pending],
        "blocking": blocking.to_dict() if blocking else None,
    }


def _validate_window(start_at: datetime, end_at: datetime) -> int:
    max_days = runtime_config.get_int("gpu.application_max_days", 7)
    now = utcnow()
    if start_at < now - timedelta(minutes=5):
        raise HTTPException(status_code=400, detail="开始时间不能早于当前时间")
    if end_at <= start_at:
        raise HTTPException(status_code=400, detail="结束时间必须晚于开始时间")
    duration = end_at - start_at
    if duration > timedelta(days=max_days):
        raise HTTPException(status_code=400, detail=f"单次申请最长 {max_days} 天")
    if start_at > now + timedelta(days=365):
        raise HTTPException(status_code=400, detail="开始时间过于遥远")
    return max_days


class ApplicationCreate(BaseModel):
    # Every application targets one concrete GPU on one server.
    serverId: int
    gpuIndex: int
    startAt: str
    endAt: str
    purpose: str = ""


class ReviewPayload(BaseModel):
    decision: str  # approve | reject
    comment: str = ""


@router.get("/eligibility")
def eligibility(serverId: int = Query(...), user: User = Depends(can_apply),
                db: Session = Depends(get_db)) -> dict:
    _require_server(db, serverId)
    return eligibility_payload(db, user, serverId)


def _effective_end(row: GpuApplication) -> datetime:
    """A released application stops occupying the GPU when it was released."""
    if row.status == "released" and row.released_at and row.released_at < row.end_at:
        return row.released_at
    return row.end_at


@router.get("/overview")
def my_overview(user: User = Depends(can_apply), db: Session = Depends(get_db)) -> dict:
    """Personal GPU workspace summary: current usage, pending request and stats."""
    now = utcnow()
    rows = (
        _base_query(db)
        .filter(GpuApplication.user_id == user.id)
        .order_by(GpuApplication.created_at.desc())
        .all()
    )
    active_list = sorted(
        (r for r in rows if r.status == "approved" and r.start_at <= now < r.end_at),
        key=lambda r: r.end_at,
    )
    active = active_list[0] if active_list else None
    upcoming = next(
        (r for r in sorted(rows, key=lambda r: r.start_at)
         if r.status == "approved" and r.start_at > now), None)
    pending_list = sorted((r for r in rows if r.status == "pending"),
                          key=lambda r: r.start_at)
    pending = pending_list[0] if pending_list else None

    approved = [r for r in rows if r.status in {"approved", "released"}]
    approved_hours = sum(
        max(0.0, (r.end_at - r.start_at).total_seconds()) / 3600 for r in approved)
    window_start = now - timedelta(days=30)
    used_seconds = 0.0
    for row in approved:
        start = max(row.start_at, window_start)
        end = min(_effective_end(row), now)
        if end > start:
            used_seconds += (end - start).total_seconds()

    # Reservations are per server, so the first free slot is the earliest end.
    # When several GPUs per server are allowed the user can apply right away.
    next_eligible = None if _allow_multi_gpu() else min(
        (r.end_at for r in rows if r.status == "approved" and r.end_at > now),
        default=None,
    )
    return {
        "active": active.to_dict() if active else None,
        "activeList": [r.to_dict() for r in active_list],
        "upcoming": upcoming.to_dict() if upcoming else None,
        "pending": pending.to_dict() if pending else None,
        "pendingList": [r.to_dict() for r in pending_list],
        "recent": [r.to_dict() for r in rows[:8]],
        "stats": {
            "totalApplications": len(rows),
            "approvedCount": len(approved),
            "approvedHours": round(approved_hours, 1),
            "last30Hours": round(used_seconds / 3600, 1),
            "pendingCount": len(pending_list),
            "activeCount": len(active_list),
            "nextEligibleAt": iso(next_eligible),
        },
        "serverTime": iso(now),
    }


@router.get("")
def list_applications(scope: str = "mine", status: str | None = None,
                      page: int = 1,
                      pageSize: int | None = Query(None, alias="pageSize"),
                      limit: int | None = None,
                      serverId: int | None = Query(None),
                      user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)) -> dict:
    granted = user_permissions(user)
    scope = scope if scope in {"mine", "all", "pending"} else "mine"
    if scope == "mine" and not ({"application.create", "application.view.all"} & granted):
        raise HTTPException(status_code=403, detail="缺少权限：application.create")
    if scope == "all" and "application.view.all" not in granted:
        raise HTTPException(status_code=403, detail="缺少权限：application.view.all")
    if scope == "pending" and "application.review" not in granted:
        raise HTTPException(status_code=403, detail="缺少权限：application.review")

    query = _base_query(db)
    if scope == "mine":
        query = query.filter(GpuApplication.user_id == user.id)
    elif scope == "pending":
        query = query.filter(GpuApplication.status == "pending")
    if status:
        query = query.filter(GpuApplication.status == status)
    if serverId is not None:
        query = query.filter(GpuApplication.server_id == serverId)

    default_size = runtime_config.get_int("ui.application_page_size", 10)
    page_size = max(1, min(200, pageSize or limit or default_size))
    total = query.count()
    pages = max(1, (total + page_size - 1) // page_size)
    page = max(1, min(int(page or 1), pages))
    rows = (
        query.order_by(GpuApplication.created_at.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return {
        "applications": [row.to_dict() for row in rows],
        "total": total,
        "page": page,
        "pages": pages,
        "pageSize": page_size,
    }


@router.get("/timeline")
def timeline(serverId: int = Query(...), days: int = 14,
             user: User = Depends(get_current_user),
             db: Session = Depends(get_db)) -> dict:
    granted = user_permissions(user)
    if not ({"application.create", "application.view.all", "application.review"} & granted):
        raise HTTPException(status_code=403, detail="缺少 GPU 申请相关权限")
    _require_server(db, serverId)

    days = max(1, min(90, days))
    # Start at local midnight so the timeline shows the current day in context
    # (and the "now" marker is not glued to the left edge).
    start = datetime.now().astimezone().replace(
        hour=0, minute=0, second=0, microsecond=0,
    ).astimezone(timezone.utc).replace(tzinfo=None)
    until = start + timedelta(days=days)
    rows = (
        _base_query(db)
        .filter(GpuApplication.server_id == serverId,
                GpuApplication.status.in_(ACTIVE_STATUSES),
                GpuApplication.start_at < until,
                GpuApplication.end_at > start)
        .order_by(GpuApplication.start_at)
        .all()
    )
    devices = _server_devices(serverId)
    return {
        "serverId": serverId,
        "from": iso(start),
        "to": iso(until),
        "days": days,
        "gpus": [
            {"index": d["index"], "name": d.get("name"), "uuid": d.get("uuid")}
            for d in gpu_settings.filter_application(serverId, devices)
        ],
        "applications": [row.to_dict() for row in rows],
    }


@router.get("/free-slots")
def free_slots(serverId: int = Query(...), gpuIndex: int = Query(..., ge=0),
               days: int = Query(14, ge=1, le=60),
               minMinutes: int = Query(30, ge=5, le=1440),
               user: User = Depends(get_current_user),
               db: Session = Depends(get_db)) -> dict:
    """Free windows for one GPU, derived from approved and pending applications."""
    granted = user_permissions(user)
    if not ({"application.create", "application.view.all", "application.review"} & granted):
        raise HTTPException(status_code=403, detail="缺少 GPU 申请相关权限")
    _require_server(db, serverId)

    devices = _server_devices(serverId)
    if gpuIndex not in {d["index"] for d in devices}:
        raise HTTPException(status_code=400, detail=f"GPU {gpuIndex} 不存在，请选择具体显卡")
    if not gpu_settings.application_enabled(serverId, gpuIndex):
        raise HTTPException(status_code=400, detail=f"GPU {gpuIndex} 当前未开放申请")

    now = utcnow()
    # Round up to the next quarter hour so suggested windows start on a clean time.
    start = now.replace(minute=0, second=0, microsecond=0) + timedelta(
        minutes=(now.minute // 15 + 1) * 15)
    until = start + timedelta(days=days)
    rows = (
        _base_query(db)
        .filter(GpuApplication.server_id == serverId,
                GpuApplication.status.in_(ACTIVE_STATUSES),
                GpuApplication.gpu_index == gpuIndex,
                GpuApplication.start_at < until,
                GpuApplication.end_at > start)
        .order_by(GpuApplication.start_at)
        .all()
    )

    slots: list[dict] = []
    cursor = start
    minimum = timedelta(minutes=max(5, min(1440, minMinutes)))

    def add_gap(gap_start: datetime, gap_end: datetime) -> None:
        if gap_end - gap_start >= minimum:
            slots.append({"startAt": iso(gap_start), "endAt": iso(gap_end)})

    for row in rows:
        if row.start_at > cursor:
            add_gap(cursor, min(row.start_at, until))
        if row.end_at > cursor:
            cursor = row.end_at
        if cursor >= until:
            break
    if cursor < until:
        add_gap(cursor, until)

    return {
        "serverId": serverId,
        "gpuIndex": gpuIndex,
        "from": iso(start),
        "to": iso(until),
        "slots": slots,
    }


@router.post("")
def create_application(payload: ApplicationCreate, user: User = Depends(can_apply),
                       db: Session = Depends(get_db)) -> dict:
    if not runtime_config.get_bool("gpu.application_enabled", True):
        raise HTTPException(status_code=400, detail="管理员已关闭 GPU 申请")

    start_at = _parse_dt(payload.startAt)
    end_at = _parse_dt(payload.endAt)
    _validate_window(start_at, end_at)

    purpose = (payload.purpose or "").strip()
    if len(purpose) < 3:
        raise HTTPException(status_code=400, detail="请填写申请用途（至少 3 个字符）")
    if len(purpose) > 500:
        raise HTTPException(status_code=400, detail="申请用途过长（最多 500 个字符）")

    server_id = payload.serverId
    _require_server(db, server_id)
    gpu_index = payload.gpuIndex
    devices = _server_devices(server_id)
    if not devices:
        raise HTTPException(status_code=400, detail="该服务器未检测到可用的 GPU，无法提交申请")
    if gpu_index not in {d["index"] for d in devices}:
        raise HTTPException(status_code=400, detail=f"GPU {gpu_index} 不存在，请选择具体显卡")
    if not gpu_settings.application_enabled(server_id, gpu_index):
        raise HTTPException(status_code=400, detail=f"GPU {gpu_index} 当前未开放申请")

    multi_server = _allow_multi_server()
    multi_gpu = _allow_multi_gpu()

    if not multi_server:
        other = _other_server_block(db, user.id, server_id)
        if other is not None:
            raise HTTPException(
                status_code=409,
                detail=(f"管理员已关闭跨服务器同时申请：你在「{_server_name(other)}」上"
                        f"还有未结束的申请（{iso(other.end_at)} 前）"),
            )

    if not multi_gpu:
        pending = (
            db.query(GpuApplication)
            .filter(GpuApplication.user_id == user.id,
                    GpuApplication.server_id == server_id,
                    GpuApplication.status == "pending")
            .count()
        )
        if pending:
            raise HTTPException(status_code=409, detail="该服务器上你有一条待审核的申请，请等待审核结果")

        blocking = _blocking_application(db, user.id, server_id)
        if blocking is not None:
            raise HTTPException(
                status_code=409,
                detail=f"该服务器上的申请尚未到期（{iso(blocking.end_at)}），到期后才能再次申请",
            )

        conflict = _user_conflict(db, user.id, server_id, start_at, end_at)
        if conflict is not None:
            raise HTTPException(
                status_code=409,
                detail=f"你在该服务器上已有时间重叠的申请（{iso(conflict.start_at)} ~ {iso(conflict.end_at)}）",
            )
    else:
        # Multiple GPUs per server are allowed, but one user holds at most one
        # reservation per GPU - another request must wait until it ends.
        held_until = _gpu_holds(db, user.id, server_id).get(gpu_index)
        if held_until is not None:
            raise HTTPException(
                status_code=409,
                detail=(f"你在该服务器的 GPU {gpu_index} 上已有未结束的申请"
                        f"（至 {iso(held_until)}），结束后才能再次申请"),
            )

    gpu_conflict = _gpu_conflict(db, server_id, gpu_index, start_at, end_at)
    if gpu_conflict is not None:
        raise HTTPException(
            status_code=409,
            detail=f"GPU {gpu_index} 在该时段已被 {gpu_conflict.user.name if gpu_conflict.user else '其他用户'} 申请",
        )

    auto_approve = runtime_config.get_bool("gpu.application_auto_approve", False)
    app_row = GpuApplication(
        user_id=user.id, server_id=server_id, gpu_index=gpu_index,
        start_at=start_at, end_at=end_at, purpose=purpose,
        status="approved" if auto_approve else "pending",
        reviewed_at=utcnow() if auto_approve else None,
        review_comment="系统自动审核通过" if auto_approve else None,
    )
    db.add(app_row)
    db.commit()
    db.refresh(app_row)
    return app_row.to_dict()


def _withdraw(db: Session, row: GpuApplication, user: User) -> dict:
    if row.user_id != user.id:
        raise HTTPException(status_code=403, detail="只能撤销自己的申请")
    if row.status != "pending":
        raise HTTPException(status_code=400, detail="只有待审核的申请可以撤销")
    row.status = "cancelled"
    row.withdrawn_at = utcnow()
    db.commit()
    db.refresh(row)
    return row.to_dict()


def _release(db: Session, row: GpuApplication, user: User) -> dict:
    granted = user_permissions(user)
    if row.user_id != user.id and "application.review" not in granted:
        raise HTTPException(status_code=403, detail="无权释放他人的申请")
    if row.status != "approved":
        raise HTTPException(status_code=400, detail="只有审核通过的申请可以释放资源")
    if row.end_at <= utcnow():
        raise HTTPException(status_code=400, detail="该申请已到期，无需释放")
    row.status = "released"
    row.released_at = utcnow()
    db.commit()
    db.refresh(row)
    return row.to_dict()


@router.post("/{application_id}/withdraw")
def withdraw_application(application_id: int, user: User = Depends(get_current_user),
                         db: Session = Depends(get_db)) -> dict:
    """A pending application can be withdrawn by its owner."""
    row = _base_query(db).filter(GpuApplication.id == application_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="申请不存在")
    return _withdraw(db, row, user)


@router.post("/{application_id}/release")
def release_application(application_id: int, user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)) -> dict:
    """An approved application can release its remaining time immediately."""
    row = _base_query(db).filter(GpuApplication.id == application_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="申请不存在")
    return _release(db, row, user)


@router.post("/{application_id}/cancel")
def cancel_application(application_id: int, user: User = Depends(get_current_user),
                       db: Session = Depends(get_db)) -> dict:
    """Backwards-compatible alias: withdraw pending, release approved."""
    row = _base_query(db).filter(GpuApplication.id == application_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="申请不存在")
    if row.status == "pending":
        return _withdraw(db, row, user)
    if row.status == "approved":
        return _release(db, row, user)
    raise HTTPException(status_code=400, detail="该申请已结束，无法撤销或释放")


@router.delete("/{application_id}")
def delete_application(application_id: int, user: User = Depends(can_delete),
                       db: Session = Depends(get_db)) -> dict:
    """Administrators can purge any application record (frees its slot at once)."""
    row = db.get(GpuApplication, application_id)
    if row is None:
        raise HTTPException(status_code=404, detail="申请不存在")
    db.delete(row)
    db.commit()
    return {"ok": True, "id": application_id}


@router.post("/{application_id}/review")
def review_application(application_id: int, payload: ReviewPayload,
                       reviewer: User = Depends(can_review),
                       db: Session = Depends(get_db)) -> dict:
    row = _base_query(db).filter(GpuApplication.id == application_id).first()
    if row is None:
        raise HTTPException(status_code=404, detail="申请不存在")
    if row.status != "pending":
        raise HTTPException(status_code=400, detail="该申请已被处理")
    if payload.decision not in {"approve", "reject"}:
        raise HTTPException(status_code=400, detail="decision 必须为 approve 或 reject")

    if payload.decision == "approve":
        if not _allow_multi_server():
            other = _other_server_block(db, row.user_id, row.server_id)
            if other is not None:
                raise HTTPException(
                    status_code=409,
                    detail=(f"管理员已关闭跨服务器同时申请：该用户在「{_server_name(other)}」上"
                            f"还有未结束的申请（ID {other.id}），无法通过"),
                )
        if row.gpu_index is not None:
            if not _allow_multi_gpu():
                conflict = _user_conflict(db, row.user_id, row.server_id,
                                          row.start_at, row.end_at, exclude_id=row.id)
                if conflict is not None:
                    raise HTTPException(
                        status_code=409,
                        detail=f"该用户在同一服务器上已有时间重叠的申请（ID {conflict.id}），无法通过",
                    )
            else:
                held_until = _gpu_holds(db, row.user_id, row.server_id,
                                        exclude_id=row.id).get(row.gpu_index)
                if held_until is not None:
                    raise HTTPException(
                        status_code=409,
                        detail=(f"该用户在同一张 GPU 上已有未结束的申请"
                                f"（至 {iso(held_until)}），无法通过"),
                    )
            gpu_conflict = _gpu_conflict(db, row.server_id, row.gpu_index,
                                         row.start_at, row.end_at, exclude_id=row.id)
            if gpu_conflict is not None:
                raise HTTPException(
                    status_code=409,
                    detail=f"GPU {row.gpu_index} 在该时段已被占用，无法通过",
                )
        elif not _available_any_gpu(db, row.server_id, row.start_at, row.end_at,
                                    exclude_id=row.id):
            raise HTTPException(status_code=409, detail="该时段所有 GPU 都已被占用，无法通过")
        row.status = "approved"
    else:
        row.status = "rejected"

    row.review_comment = (payload.comment or "").strip()[:500] or None
    row.reviewer_id = reviewer.id
    row.reviewed_at = utcnow()
    db.commit()
    db.refresh(row)
    return row.to_dict()