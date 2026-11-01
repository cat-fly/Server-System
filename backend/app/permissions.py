"""Permission catalogue and default role assignments."""

from __future__ import annotations

# code, name, group, description
PERMISSIONS: list[tuple[str, str, str, str]] = [
    ("server.manage", "管理服务器", "服务器", "添加、编辑、删除服务器并测试 SSH 连接"),
    ("dashboard.view", "查看服务器看板", "监控", "进入服务器看板页面"),
    ("dashboard.cpu", "看板：CPU 模块", "看板模块", "显示 CPU 使用率、核心频率、时间分布与趋势"),
    ("dashboard.memory", "看板：内存模块", "看板模块", "显示物理内存、交换分区与内存趋势"),
    ("dashboard.disk", "看板：磁盘模块", "看板模块", "显示磁盘容量、读写速率与分区明细"),
    ("dashboard.network", "看板：网络模块", "看板模块", "显示网络吞吐、接口状态与连接数"),
    ("dashboard.system", "看板：系统信息", "看板模块", "显示主机名、系统、内核、运行时长等"),
    ("dashboard.processes", "看板：Top 进程", "看板模块", "显示资源占用最高的进程列表"),
    ("process.view", "查看进程列表", "监控", "读取主机进程列表（只读，不允许终止）"),
    ("gpu.view", "查看 GPU 状态", "GPU", "进入 GPU 看板页面"),
    ("gpu.detail", "GPU：设备详情", "GPU", "显示每张显卡的算力、显存、频率、PCIe 与健康信息"),
    ("gpu.history", "GPU：趋势图表", "GPU", "显示 GPU 算力、显存、温度与功耗趋势"),
    ("gpu.tasks", "GPU：任务列表", "GPU", "显示占用显卡的进程、Python 任务与任务汇总"),
    ("gpu.manage", "管理 GPU 可见性与可用性", "GPU", "控制每张显卡是否在看板显示、是否允许用户申请使用"),
    ("gpu.task.stop", "停止 GPU 任务", "GPU", "终止运行在 GPU 上的进程（需二次确认）"),
    ("process.stop", "终止系统进程", "系统", "向主机进程发送 SIGTERM/SIGKILL"),
    ("terminal.use", "使用 Web 终端", "系统", "打开容器内交互式 Shell"),
    ("terminal.host", "使用宿主机终端", "系统", "直接进入宿主机命名空间，等同以 root 登录服务器（风险极高）"),
    ("application.create", "申请使用 GPU", "GPU 申请", "提交 GPU 使用申请并查看自己的申请"),
    ("application.review", "审核 GPU 申请", "GPU 申请", "通过或驳回其他用户的 GPU 申请"),
    ("application.view.all", "查看全部 GPU 申请", "GPU 申请", "查看所有用户的申请记录与占用时间轴"),
    ("user.manage", "用户管理", "权限", "创建、编辑、停用、删除用户并分配角色"),
    ("role.manage", "角色与权限管理", "权限", "创建角色并调整角色拥有的权限"),
    ("config.manage", "配置管理", "系统", "修改运行时配置参数"),
]

ALL_PERMISSIONS: list[str] = [p[0] for p in PERMISSIONS]

DASHBOARD_MODULES = [
    "dashboard.cpu", "dashboard.memory", "dashboard.disk", "dashboard.network",
    "dashboard.system", "dashboard.processes",
]
GPU_MODULES = ["gpu.detail", "gpu.history", "gpu.tasks"]

DEFAULT_ROLES: dict[str, dict] = {
    "readonly": {
        "name": "只读用户",
        "description": "默认可查看服务器看板全部模块",
        "permissions": ["dashboard.view", *DASHBOARD_MODULES],
        "is_system": True,
    },
    "user": {
        "name": "普通用户",
        "description": "可查看看板与 GPU 状态，并申请使用 GPU",
        "permissions": ["dashboard.view", *DASHBOARD_MODULES,
                        "gpu.view", *GPU_MODULES, "application.create"],
        "is_system": True,
    },
    "admin": {
        "name": "管理员",
        "description": "拥有全部权限，可管理用户、角色、配置与任务",
        "permissions": ALL_PERMISSIONS,
        "is_system": True,
    },
}

ROLE_ICONS = {"readonly": "eye", "user": "user", "admin": "shield"}