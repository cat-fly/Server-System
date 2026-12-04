export interface SystemInfo {
  hostname: string;
  fqdn: string;
  os: string;
  platform: string;
  platformDetail: string;
  machine: string;
  kernel: string;
  pythonVersion: string;
  cpuModel: string;
  cpuCoresLogical: number;
  cpuCoresPhysical: number;
  cpuFreqCurrent: number | null;
  cpuFreqMin: number | null;
  cpuFreqMax: number | null;
  loadAverage: number[] | null;
  bootTime: number;
  uptimeSeconds: number;
  now: number;
  users: { name: string; terminal: string | null; host: string | null; started: number }[];
  pidCount: number;
}

export interface CpuStats {
  percent: number;
  perCpu: number[];
  breakdown: Record<string, number>;
  freq: { current: number | null; min: number | null; max: number | null };
  freqPerCpu: number[];
  counters: {
    ctxSwitches: number;
    interrupts: number;
    softInterrupts: number;
    syscalls: number;
  };
}

export interface MemoryStats {
  virtual: {
    total: number;
    available: number;
    used: number;
    free: number;
    percent: number;
    active: number | null;
    inactive: number | null;
    buffers: number | null;
    cached: number | null;
    shared: number | null;
    slab: number | null;
    totalMB: number;
    usedMB: number;
    availableMB: number;
  };
  swap: {
    total: number;
    used: number;
    free: number;
    percent: number;
    totalMB: number;
    usedMB: number;
    sinRate: number;
    soutRate: number;
  };
}

export interface Partition {
  device: string;
  mountpoint: string;
  fstype: string;
  opts: string;
  total: number;
  used: number;
  free: number;
  percent: number;
}

export interface DiskDevice {
  name: string;
  readRate: number;
  writeRate: number;
  readOpsRate: number;
  writeOpsRate: number;
  readBytesTotal: number;
  writeBytesTotal: number;
  ioTimeTotal: number;
}

export interface DiskStats {
  partitions: Partition[];
  devices: DiskDevice[];
  readRate: number;
  writeRate: number;
}

export interface NetworkInterface {
  name: string;
  isUp: boolean | null;
  speed: number | null;
  mtu: number | null;
  addresses: { family: string; address: string; netmask: string | null }[];
  sendRate: number;
  recvRate: number;
  packetsSentRate: number;
  packetsRecvRate: number;
  errin: number;
  errout: number;
  dropin: number;
  dropout: number;
  bytesSentTotal: number;
  bytesRecvTotal: number;
}

export interface NetworkStats {
  interfaces: NetworkInterface[];
  sendRate: number;
  recvRate: number;
  connections: Record<string, number>;
  connectionTotal: number;
  listeningPorts: number;
  source?: 'host' | 'container';
}

export interface TempSensor {
  chip: string;
  label: string;
  value: number;
  critical: number | null;
  high?: number | null;
  source: string;
}

export interface TemperatureStats {
  sensors: TempSensor[];
  fans: { chip: string; label: string; rpm: number }[];
  cpu: number | null;
  available: boolean;
}

export interface GpuDevice {
  index: number;
  name: string | null;
  uuid: string | null;
  pciBusId: string | null;
  driverVersion: string | null;
  serial: string | null;
  vbiosVersion: string | null;
  pstate: string | null;
  temperature: number | null;
  memoryTemperature: number | null;
  utilization: number | null;
  memoryUtilization: number | null;
  encoderUtilization: number | null;
  decoderUtilization: number | null;
  memory: { total: number | null; used: number | null; free: number | null };
  power: {
    draw: number | null;
    limit: number | null;
    defaultLimit: number | null;
    minLimit: number | null;
    maxLimit: number | null;
    enforcedLimit: number | null;
    effectiveLimit: number | null;
    percent: number | null;
  };
  fanSpeed: number | null;
  clocks: {
    graphics: number | null;
    sm: number | null;
    memory: number | null;
    maxGraphics: number | null;
    maxSm: number | null;
    maxMemory: number | null;
  };
  pcie: {
    genCurrent: number | null;
    genMax: number | null;
    widthCurrent: number | null;
    widthMax: number | null;
  };
  ecc: { mode: string | null; corrected: number | null; uncorrected: number | null };
  persistenceMode: string | null;
  computeMode: string | null;
  displayMode: string | null;
  displayActive: string | null;
  retiredPagesPending: string | null;
  encoderSessions: number | null;
  encoderFps: number | null;
}

export interface GpuAdminItem extends GpuDevice {
  gpuIndex: number;
  visible: boolean;
  applicationEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface GpuAdminResponse {
  serverId: number;
  serverName: string;
  available: boolean;
  reason: string | null;
  driver: { driverVersion?: string | null; cudaVersion?: string; smiVersion?: string };
  gpus: GpuAdminItem[];
}

export interface GpuState {
  available: boolean;
  reason: string | null;
  driver: { driverVersion?: string | null; cudaVersion?: string; smiVersion?: string };
  gpus: GpuDevice[];
}

export interface ProcessInfo {
  pid: number;
  name: string;
  username: string;
  status: string | null;
  cpuPercent: number;
  memoryPercent: number;
  memoryRss: number;
  numThreads: number | null;
  createTime: number;
  cmdline: string;
  exe: string;
}

export interface ProcessScan {
  scannedAt: number | null;
  seconds: number;
  interval: number;
  total: number;
  details: boolean;
}

export interface ProcessResponse {
  sort: string;
  limit: number;
  total: number;
  scannedAt: number | null;
  scanSeconds: number;
  details: boolean;
  processes: ProcessInfo[];
  byStatus: Record<string, number>;
}

export interface GpuProcess {
  pid: number;
  gpuUuid: string | null;
  gpuIndex: number | null;
  processName: string;
  usedMemoryMiB: number | null;
  user: string | null;
  cpuPercent: number | null;
  memoryRss: number | null;
  memoryPercent: number | null;
  cmdline: string | null;
  status: string | null;
  threads: number | null;
  createTime: number | null;
  running: boolean;
  isPython: boolean;
}

export interface GpuProcessResponse {
  available: boolean;
  reason: string | null;
  gpus: { index: number; name: string | null; uuid: string | null }[];
  processes: GpuProcess[];
  processControlEnabled: boolean;
}

export interface Environment {
  hostRoot: string | null;
  historySize: number;
  refreshInterval: number;
  processInterval: number;
  terminalEnabled: boolean;
  shell: string;
  authEnabled: boolean;
  processControlEnabled: boolean;
}

export interface ServerOption {
  id: number;
  name: string;
  hostname: string;
  ip: string;
  /** ssh = 远程 SSH；local = 直接纳管运行本服务的机器 */
  transport?: 'ssh' | 'local';
  isLocal?: boolean;
  enabled: boolean;
  status: 'online' | 'offline' | 'error' | 'unknown';
  gpuCount: number;
}

export interface ServerInfo {
  id: number;
  name: string;
  hostname: string;
  ip: string;
  port: number;
  username: string;
  transport?: 'ssh' | 'local';
  isLocal?: boolean;
  enabled: boolean;
  status: 'online' | 'offline' | 'error' | 'unknown';
  error: string | null;
  lastSeenAt: string | null;
  gpuCount: number;
  hasPassword: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ServerTestResult {
  ok: boolean;
  error?: string;
  hostname?: string;
  uid?: number | null;
  python?: string;
  pythonVersion?: string;
  nvidiaSmi?: string | null;
  sudoNonInteractive?: boolean;
  gpuCount?: number;
}

export interface Snapshot {
  ts: number;
  interval: number;
  collectSeconds: number;
  system: SystemInfo;
  cpu: CpuStats;
  memory: MemoryStats;
  disk: DiskStats;
  network: NetworkStats;
  temperature: TemperatureStats;
  gpu: GpuState;
  processes: ProcessInfo[];
  processScan: ProcessScan;
  environment: Environment;
  server?: { id: number; name: string; hostname: string; ip: string };
  error?: string;
}

export interface HistoryGpuPoint {
  index: number;
  util: number | null;
  memUtil: number | null;
  memUsed: number | null;
  temp: number | null;
  power: number | null;
}

export interface HistoryPoint {
  ts: number;
  cpu: number;
  mem: number | null;
  swap: number | null;
  load1: number | null;
  cpuTemp: number | null;
  netUp: number;
  netDown: number;
  diskRead: number;
  diskWrite: number;
  gpu: HistoryGpuPoint[];
}

export interface SessionUser {
  id: number;
  account: string;
  name: string;
  email: string | null;
  active: boolean;
  role: { id: number; code: string; name: string };
  createdAt: string | null;
  lastLoginAt: string | null;
}

export interface AuthStatus {
  authEnabled: boolean;
  authenticated: boolean;
  user: SessionUser | null;
  permissions: string[];
  /** 按用户隔离存储的界面偏好（页面窗口、筛选项等）。 */
  prefs: Record<string, unknown>;
  terminalEnabled: boolean;
  processControlEnabled: boolean;
  shell: string;
  hostRoot: string | null;
  gpuAvailable: boolean;
  refreshInterval: number;
  passwordMinLength: number;
  serverView: {
    restricted: boolean;
    allowed: boolean;
    hasActiveGpu: boolean;
    exempt: boolean;
  };
  application: {
    enabled: boolean;
    maxDays: number;
    pageSize: number;
    notice: string;
    autoApprove: boolean;
    /** Whether a user may hold reservations on several servers at once. */
    multiServer?: boolean;
    /** Whether a user may hold several reservations on the same server. */
    multiGpuSameServer?: boolean;
  };
}

export interface PermissionInfo {
  code: string;
  name: string;
  group: string;
  description: string;
}

export interface PermissionGroup {
  group: string;
  items: PermissionInfo[];
}

export interface RoleInfo {
  id: number;
  code: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

export interface ManagedUser {
  id: number;
  account: string;
  name: string;
  email: string | null;
  active: boolean;
  role: { id: number; code: string; name: string };
  createdAt: string | null;
  lastLoginAt: string | null;
}

export type ApplicationStatus =
  | 'pending' | 'approved' | 'rejected' | 'cancelled' | 'released' | 'expired';

export interface GpuApplication {
  id: number;
  userId: number;
  userName: string | null;
  userAccount: string | null;
  serverId: number | null;
  serverName: string | null;
  gpuIndex: number | null;
  startAt: string;
  endAt: string;
  purpose: string;
  status: ApplicationStatus;
  reviewComment: string | null;
  reviewerName: string | null;
  reviewedAt: string | null;
  withdrawnAt: string | null;
  releasedAt: string | null;
  createdAt: string;
}

export interface GpuSummary {
  index: number;
  name: string | null;
  uuid: string | null;
}

export interface Eligibility {
  serverId: number;
  enabled: boolean;
  maxDays: number;
  pageSize: number;
  notice: string;
  autoApprove: boolean;
  allowMultiServer?: boolean;
  allowMultiGpuSameServer?: boolean;
  canApply: boolean;
  reason: string | null;
  nextEligibleAt: string | null;
  gpus: GpuSummary[];
  /** GPUs already held by the current user (one active request per card). */
  busyGpus?: { index: number; until: string }[];
  pending: GpuApplication[];
  blocking: GpuApplication | null;
}

export interface FreeSlot {
  startAt: string;
  endAt: string;
}

export interface FreeSlotResponse {
  serverId: number;
  gpuIndex: number;
  from: string;
  to: string;
  slots: FreeSlot[];
}

export interface ApplicationTimeline {
  serverId: number;
  from: string;
  to: string;
  days: number;
  gpus: GpuSummary[];
  applications: GpuApplication[];
}

export interface MyGpuStats {
  totalApplications: number;
  approvedCount: number;
  approvedHours: number;
  last30Hours: number;
  pendingCount: number;
  activeCount?: number;
  nextEligibleAt: string | null;
}

export interface MyGpuOverview {
  active: GpuApplication | null;
  activeList: GpuApplication[];
  upcoming: GpuApplication | null;
  pending: GpuApplication | null;
  pendingList: GpuApplication[];
  recent: GpuApplication[];
  stats: MyGpuStats;
  serverTime: string;
}

export interface ConfigEntry {
  key: string;
  label: string;
  group: string;
  type: 'bool' | 'int' | 'float' | 'string';
  value: string;
  default: string;
  min: number | null;
  max: number | null;
  env: string | null;
  description: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface KillResult {
  pid: number;
  ok: boolean;
  signal?: string;
  exited?: boolean;
  name?: string;
  hint?: string;
  detail?: string;
}
