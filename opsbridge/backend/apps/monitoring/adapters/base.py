from dataclasses import dataclass
from datetime import datetime
import ipaddress
from apps.audit.services import get_setting
from apps.inventory.models import NetworkDevice
from apps.monitoring.models import MonitoringAllowlist


@dataclass
class CheckOutcome:
    result: str  # SUCCESS | DEGRADED | FAILURE
    latency_ms: float | None
    packet_loss_pct: float
    error_message: str
    environment: str  # SIMULATION | REAL
    check_type: str  # SIMULATED | ICMP | TCP
    checked_at: datetime


def validate_real_monitoring_target(device: NetworkDevice) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    """Strictly validates that real monitoring is enabled, device is authorized, and IP is allowlisted."""
    mode = get_setting("monitoring_mode", "SIMULATION")
    if mode != "REAL":
        raise PermissionError("Real monitoring refused: system monitoring_mode is SIMULATION.")

    cfg = getattr(device, "monitoring_config", None)
    if not cfg or not cfg.real_monitoring_allowed:
        raise PermissionError(f"Real monitoring refused: device '{device.name}' is not authorized for real checks.")

    ip_obj = ipaddress.ip_address(str(device.ip_address).strip())
    # Reject IPv4-mapped IPv6 bypasses by unwrapping if needed
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped:
        ip_obj = ip_obj.ipv4_mapped

    active_rules = list(MonitoringAllowlist.objects.filter(is_active=True))
    matched_rule = None
    for rule in active_rules:
        net = ipaddress.ip_network(rule.cidr, strict=False)
        if ip_obj in net:
            matched_rule = rule
            break

    if matched_rule is None:
        raise PermissionError(f"Real monitoring refused: target IP {ip_obj} is not in MonitoringAllowlist.")

    is_special = ip_obj.is_loopback or ip_obj.is_link_local or ip_obj.is_multicast or ip_obj.is_unspecified
    if is_special and not matched_rule.allow_loopback_or_link_local:
        raise PermissionError(f"Real monitoring refused: special/loopback/link-local address {ip_obj} is blocked.")

    return ip_obj
