from rest_framework import serializers
from .models import MonitoringAllowlist, MonitoringCheck, SimulationDeviceState


class MonitoringCheckSerializer(serializers.ModelSerializer):
    device_name = serializers.CharField(source="device.name", read_only=True)
    device_ip = serializers.CharField(source="device.ip_address", read_only=True)

    class Meta:
        model = MonitoringCheck
        fields = [
            "id",
            "device",
            "device_name",
            "device_ip",
            "check_type",
            "environment",
            "result",
            "latency_ms",
            "packet_loss_pct",
            "error_message",
            "checked_at",
        ]


class MonitoringAllowlistSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.full_name", read_only=True, default=None)

    class Meta:
        model = MonitoringAllowlist
        fields = ["id", "cidr", "description", "allow_loopback_or_link_local", "is_active", "created_by_name", "created_at"]


class SimulationDeviceStateSerializer(serializers.ModelSerializer):
    device_id = serializers.IntegerField(source="device.id", read_only=True)
    device_name = serializers.CharField(source="device.name", read_only=True)
    hostname = serializers.CharField(source="device.hostname", read_only=True)
    ip_address = serializers.CharField(source="device.ip_address", read_only=True)
    category_name = serializers.CharField(source="device.category.name", read_only=True)
    criticality = serializers.CharField(source="device.criticality", read_only=True)
    device_status = serializers.CharField(source="device.status", read_only=True)
    consecutive_failures = serializers.IntegerField(source="device.consecutive_failures", read_only=True)
    consecutive_successes = serializers.IntegerField(source="device.consecutive_successes", read_only=True)
    failure_threshold = serializers.IntegerField(source="device.monitoring_config.failure_threshold", read_only=True)
    recovery_threshold = serializers.IntegerField(source="device.monitoring_config.recovery_threshold", read_only=True)
    last_checked_at = serializers.DateTimeField(source="device.last_checked_at", read_only=True)

    class Meta:
        model = SimulationDeviceState
        fields = [
            "id",
            "device_id",
            "device_name",
            "hostname",
            "ip_address",
            "category_name",
            "criticality",
            "device_status",
            "consecutive_failures",
            "consecutive_successes",
            "failure_threshold",
            "recovery_threshold",
            "last_checked_at",
            "forced_status",
            "base_latency_ms",
            "simulated_latency_ms",
            "simulated_packet_loss_pct",
            "intermittent_failure_rate",
            "scenario_name",
            "updated_at",
        ]
