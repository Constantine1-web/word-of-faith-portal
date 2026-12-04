from django.contrib.auth import authenticate
from rest_framework import serializers
from .models import Department, EngineerProfile, EngineerSkill, Skill, User, UserRole


class UserRoleSerializer(serializers.ModelSerializer):
    class Meta:
        model = UserRole
        fields = ["id", "code", "name", "description"]


class DepartmentSerializer(serializers.ModelSerializer):
    member_count = serializers.IntegerField(source="members.count", read_only=True)

    class Meta:
        model = Department
        fields = ["id", "name", "code", "description", "is_active", "member_count", "created_at"]


class SkillSerializer(serializers.ModelSerializer):
    class Meta:
        model = Skill
        fields = ["id", "name", "slug", "category", "description"]


class EngineerSkillSerializer(serializers.ModelSerializer):
    skill_id = serializers.PrimaryKeyRelatedField(
        queryset=Skill.objects.all(), source="skill", write_only=True
    )
    skill = SkillSerializer(read_only=True)

    class Meta:
        model = EngineerSkill
        fields = ["id", "skill", "skill_id", "proficiency"]


class EngineerProfileSummarySerializer(serializers.ModelSerializer):
    engineer_skills = EngineerSkillSerializer(many=True, read_only=True)
    utilization_pct = serializers.FloatField(read_only=True)

    class Meta:
        model = EngineerProfile
        fields = [
            "id",
            "specialisation",
            "availability",
            "active_workload",
            "max_workload",
            "utilization_pct",
            "on_call",
            "on_call_tier",
            "shift_start",
            "shift_end",
            "engineer_skills",
            "updated_at",
        ]


class UserSerializer(serializers.ModelSerializer):
    role_code = serializers.CharField(source="role.code", read_only=True)
    role_name = serializers.CharField(source="role.name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True, default=None)
    engineer_profile = EngineerProfileSummarySerializer(read_only=True)

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "full_name",
            "role",
            "role_code",
            "role_name",
            "department",
            "department_name",
            "phone",
            "job_title",
            "is_active",
            "mfa_enabled",
            "date_joined",
            "engineer_profile",
        ]


class UserCreateUpdateSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, required=False, min_length=8)
    role_code = serializers.SlugRelatedField(
        source="role",
        slug_field="code",
        queryset=UserRole.objects.all(),
        required=False,
    )
    specialisation = serializers.ChoiceField(
        choices=EngineerProfile.Specialisation.choices,
        required=False,
        write_only=True,
    )
    max_workload = serializers.IntegerField(required=False, min_value=1, max_value=50, write_only=True)

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "full_name",
            "password",
            "role",
            "role_code",
            "department",
            "phone",
            "job_title",
            "is_active",
            "specialisation",
            "max_workload",
        ]
        extra_kwargs = {"role": {"required": False}}

    def validate(self, attrs):
        if self.instance is None and not attrs.get("password"):
            raise serializers.ValidationError({"password": "Password is required when creating a user."})
        if self.instance is None and not attrs.get("role"):
            raise serializers.ValidationError({"role": "User role is required."})
        return attrs

    def create(self, validated_data):
        password = validated_data.pop("password")
        specialisation = validated_data.pop("specialisation", EngineerProfile.Specialisation.INFRASTRUCTURE)
        max_workload = validated_data.pop("max_workload", 5)
        user = User.objects.create_user(password=password, **validated_data)
        if user.role.code == UserRole.Code.ENGINEER:
            EngineerProfile.objects.get_or_create(
                user=user,
                defaults={"specialisation": specialisation, "max_workload": max_workload},
            )
        return user

    def update(self, instance, validated_data):
        password = validated_data.pop("password", None)
        specialisation = validated_data.pop("specialisation", None)
        max_workload = validated_data.pop("max_workload", None)

        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        if password:
            instance.set_password(password)
        instance.save()

        if instance.role.code == UserRole.Code.ENGINEER:
            profile, _ = EngineerProfile.objects.get_or_create(user=instance)
            updated_fields = []
            if specialisation is not None:
                profile.specialisation = specialisation
                updated_fields.append("specialisation")
            if max_workload is not None:
                profile.max_workload = max_workload
                updated_fields.append("max_workload")
            if updated_fields:
                profile.save(update_fields=updated_fields)

        return instance


class LoginSerializer(serializers.Serializer):
    email = serializers.EmailField()
    password = serializers.CharField(write_only=True)
    otp_code = serializers.CharField(write_only=True, required=False, allow_blank=True, default="")

    def validate(self, attrs):
        import pyotp

        email = attrs["email"].strip().lower()
        password = attrs["password"]
        otp_code = (attrs.get("otp_code") or "").strip()
        user = authenticate(request=self.context.get("request"), username=email, password=password)
        if user is None:
            raise serializers.ValidationError("Invalid email or password.")
        if not user.is_active:
            raise serializers.ValidationError("This account has been deactivated. Contact an administrator.")
        if user.mfa_enabled and user.mfa_secret:
            if not otp_code:
                raise serializers.ValidationError({"otp_code": "MFA verification code is required."})
            totp = pyotp.TOTP(user.mfa_secret)
            if not totp.verify(otp_code, valid_window=1):
                raise serializers.ValidationError({"otp_code": "Invalid or expired MFA code."})
        attrs["user"] = user
        return attrs


class EngineerDetailSerializer(serializers.ModelSerializer):
    user_id = serializers.IntegerField(source="user.id", read_only=True)
    email = serializers.EmailField(source="user.email", read_only=True)
    full_name = serializers.CharField(source="user.full_name", read_only=True)
    department_name = serializers.CharField(source="user.department.name", read_only=True, default=None)
    is_active = serializers.BooleanField(source="user.is_active", read_only=True)
    engineer_skills = EngineerSkillSerializer(many=True, read_only=True)
    utilization_pct = serializers.FloatField(read_only=True)
    skill_updates = serializers.ListField(
        child=serializers.DictField(),
        write_only=True,
        required=False,
    )

    class Meta:
        model = EngineerProfile
        fields = [
            "id",
            "user_id",
            "email",
            "full_name",
            "department_name",
            "is_active",
            "specialisation",
            "availability",
            "active_workload",
            "max_workload",
            "utilization_pct",
            "on_call",
            "on_call_tier",
            "shift_start",
            "shift_end",
            "engineer_skills",
            "skill_updates",
            "updated_at",
        ]
        read_only_fields = ["active_workload"]

    def update(self, instance, validated_data):
        skill_updates = validated_data.pop("skill_updates", None)
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        instance.save()

        if skill_updates is not None:
            EngineerSkill.objects.filter(engineer=instance).delete()
            for item in skill_updates:
                skill_id = item.get("skill_id")
                proficiency = int(item.get("proficiency", 3))
                if skill_id:
                    EngineerSkill.objects.create(
                        engineer=instance,
                        skill_id=skill_id,
                        proficiency=max(1, min(5, proficiency)),
                    )
        return instance
