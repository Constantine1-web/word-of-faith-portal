import ipaddress
from rest_framework import serializers
from .models import DeviceCategory, DeviceMonitoringConfiguration, DeviceStatusHistory, NetworkDevice


class DeviceCategorySerializer(serializers.ModelSerializer):
    required_skill_name = serializers.CharField(source="default_required_skill.name", read_only=True, default=None)

    class Meta:
        model = DeviceCategory
        fields = ["id", "name", "slug", "default_required_skill", "required_skill_name"]


class DeviceMonitoringConfigurationSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeviceMonitoringConfiguration
        fields = [
            "method",
            "interval_seconds",
            "tcp_port",
            "http_path",
            "failure_threshold",
            "recovery_threshold",
            "latency_degraded_ms",
            "packet_loss_degraded_pct",
            "real_monitoring_allowed",
        ]

    def validate(self, attrs):
        method = attrs.get("method", getattr(self.instance, "method", None))
        tcp_port = attrs.get("tcp_port", getattr(self.instance, "tcp_port", None))
        if method in (DeviceMonitoringConfiguration.Method.TCP, DeviceMonitoringConfiguration.Method.HTTP) and not tcp_port:
            raise serializers.ValidationError({"tcp_port": "tcp_port is required when monitoring method is TCP or HTTP."})
        return attrs


class DeviceStatusHistorySerializer(serializers.ModelSerializer):
    changed_by_name = serializers.CharField(source="changed_by.full_name", read_only=True, default="Monitoring Engine")

    class Meta:
        model = DeviceStatusHistory
        fields = ["id", "previous_status", "new_status", "reason", "changed_by_name", "changed_at"]


class NetworkDeviceSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default=None)
    owner_name = serializers.CharField(source="owner.full_name", read_only=True, default=None)
    parent_device_name = serializers.CharField(source="parent_device.name", read_only=True, default=None)
    monitoring_config = DeviceMonitoringConfigurationSerializer(required=False)

    class Meta:
        model = NetworkDevice
        fields = [
            "id",
            "name",
            "hostname",
            "ip_address",
            "category",
            "category_name",
            "department",
            "department_name",
            "location",
            "description",
            "owner",
            "owner_name",
            "parent_device",
            "parent_device_name",
            "criticality",
            "expected_availability",
            "status",
            "last_checked_at",
            "last_online_at",
            "consecutive_failures",
            "consecutive_successes",
            "is_active",
            "monitoring_config",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["last_checked_at", "last_online_at", "consecutive_failures", "consecutive_successes"]

    def validate_ip_address(self, value):
        try:
            return str(ipaddress.ip_address(str(value).strip()))
        except ValueError as exc:
            raise serializers.ValidationError(f"Invalid IP address: {exc}")

    def validate_hostname(self, value):
        return value.strip().lower()

    def create(self, validated_data):
        config_data = validated_data.pop("monitoring_config", {})
        device = NetworkDevice.objects.create(**validated_data)
        DeviceMonitoringConfiguration.objects.create(device=device, **config_data)
        # Ensure simulation state exists for new device
        from apps.monitoring.models import SimulationDeviceState
        SimulationDeviceState.objects.get_or_create(device=device)
        return device

    def update(self, instance, validated_data):
        config_data = validated_data.pop("monitoring_config", None)
        old_status = instance.status
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        instance.save()

        if old_status != instance.status:
            request = self.context.get("request")
            DeviceStatusHistory.objects.create(
                device=instance,
                previous_status=old_status,
                new_status=instance.status,
                reason="Administrative status update",
                changed_by=request.user if request else None,
            )

        if config_data is not None:
            cfg, _ = DeviceMonitoringConfiguration.objects.get_or_create(device=instance)
            for attr, val in config_data.items():
                setattr(cfg, attr, val)
            cfg.full_clean()
            cfg.save()

        return instance


class LightweightDeviceOptionSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source="category.name", read_only=True)

    class Meta:
        model = NetworkDevice
        fields = ["id", "name", "hostname", "ip_address", "category_name", "location", "status"]
