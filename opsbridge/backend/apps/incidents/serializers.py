from rest_framework import serializers
from apps.monitoring.serializers import MonitoringCheckSerializer
from .models import Incident, IncidentEvidence


class IncidentEvidenceSerializer(serializers.ModelSerializer):
    check = MonitoringCheckSerializer(source="monitoring_check", read_only=True)

    class Meta:
        model = IncidentEvidence
        fields = ["id", "note", "recorded_at", "check"]


class IncidentSerializer(serializers.ModelSerializer):
    device_name = serializers.CharField(source="device.name", read_only=True)
    device_ip = serializers.CharField(source="device.ip_address", read_only=True)
    device_status = serializers.CharField(source="device.status", read_only=True)
    device_criticality = serializers.CharField(source="device.criticality", read_only=True)
    ticket_id = serializers.IntegerField(source="ticket.id", read_only=True, default=None)
    ticket_reference = serializers.CharField(source="ticket.reference", read_only=True, default=None)
    ticket_priority = serializers.CharField(source="ticket.priority", read_only=True, default=None)
    ticket_status = serializers.CharField(source="ticket.status", read_only=True, default=None)
    assigned_engineer_name = serializers.CharField(
        source="ticket.assigned_engineer.full_name", read_only=True, default=None
    )

    class Meta:
        model = Incident
        fields = [
            "id",
            "device",
            "device_name",
            "device_ip",
            "device_status",
            "device_criticality",
            "ticket_id",
            "ticket_reference",
            "ticket_priority",
            "ticket_status",
            "assigned_engineer_name",
            "condition_type",
            "status",
            "failure_count",
            "reopen_count",
            "suppressed_downstream_count",
            "is_flapping",
            "detected_at",
            "recovered_at",
            "resolved_at",
            "auto_generated",
            "summary",
        ]


class IncidentDetailSerializer(IncidentSerializer):
    evidence = IncidentEvidenceSerializer(many=True, read_only=True)

    class Meta(IncidentSerializer.Meta):
        fields = IncidentSerializer.Meta.fields + ["evidence"]
