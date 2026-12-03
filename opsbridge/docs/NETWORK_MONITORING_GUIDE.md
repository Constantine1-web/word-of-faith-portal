# Network Monitoring Guide — OpsBridge

## 1. Networking Fundamentals Implemented
- **IP Addressing & Validation**: Every `NetworkDevice` stores a canonicalized IPv4 or IPv6 address validated via Python's `ipaddress.ip_address()`. Targets in `MonitoringAllowlist` are parsed via `ipaddress.ip_network(strict=False)`.
- **ICMP (Internet Control Message Protocol)**: Used by ping checks to verify Layer-3 reachability and measure Round-Trip Time (RTT latency in ms) and packet loss percentage via Echo Request / Echo Reply packets.
- **TCP Connectivity Checks**: Verifies Layer-4 service reachability by opening a socket handshake (`socket.create_connection((ip, port), timeout=3.0)`) against an explicitly configured application port (e.g., `8080`, `443`, `445`, `9100`). OpsBridge never performs broad port scanning.

## 2. Simulation Mode vs. Real Monitoring Mode

| Aspect | Simulation Mode (Default) | Real Monitoring Mode (Optional, Admin-Gated) |
|---|---|---|
| **System Setting** | `monitoring_mode = "SIMULATION"` | `monitoring_mode = "REAL"` |
| **Adapter Used** | `SimulationMonitoringAdapter` | `ICMPMonitoringAdapter` / `TCPMonitoringAdapter` |
| **Targets** | Fictional lab network (`192.168.10.x`) | Only devices with `real_monitoring_allowed=True` AND IP in active `MonitoringAllowlist` |
| **Output Labeling** | Explicitly recorded as `environment="SIMULATION"` | Recorded as `environment="REAL"` |
| **Safety Controls** | No OS network calls executed | `subprocess.run(..., shell=False, timeout=5)`, no hostname shell interpolation, loopback/link-local blocked unless explicitly approved |

> **Important:** Simulated monitoring results represent laboratory simulation telemetry generated from `SimulationDeviceState`, never real network observations.

## 3. Device Status State Machine & Thresholds
OpsBridge separates raw check results (`SUCCESS`, `DEGRADED`, `FAILURE`) from the operational device status (`ONLINE`, `DEGRADED`, `OFFLINE`, `UNKNOWN`, `MAINTENANCE`):
- **Online**: Healthy check within `latency_degraded_ms` (default `150 ms`) and `packet_loss_degraded_pct` (default `10%`).
- **Degraded**: Check responded, but latency or packet loss exceeded configured degraded thresholds.
- **Offline**: Reached `failure_threshold` (default `3`) consecutive failures. Single transient probe failures do **not** trigger false outages.
- **Recovery (`OFFLINE -> ONLINE`)**: Requires `recovery_threshold` (default `2`) consecutive healthy checks to prevent false recovery alerts on flapping links.
- **Maintenance**: Administratively paused; monitoring scheduler skips devices in `MAINTENANCE`.

## 4. Scheduled Execution & Retention
- Celery Beat runs `run_scheduled_monitoring_cycle` every **20 seconds**, dispatching `execute_device_check_task` for devices whose `last_checked_at + interval_seconds <= now`.
- A daily pruning task (`prune_old_monitoring_checks_task`) cleans raw `MonitoringCheck` rows older than `monitoring_retention_days` (default 30 days) while preserving every check linked to `IncidentEvidence`.
