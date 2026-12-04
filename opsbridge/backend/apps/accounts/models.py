from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.contrib.auth.models import PermissionsMixin
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.utils import timezone


class UserRole(models.Model):
    class Code(models.TextChoices):
        ADMIN = "ADMIN", "System Administrator"
        IT_MANAGER = "IT_MANAGER", "IT Manager"
        ENGINEER = "ENGINEER", "IT Support Engineer"
        EMPLOYEE = "EMPLOYEE", "Employee / Requester"

    code = models.CharField(max_length=30, unique=True, choices=Code.choices)
    name = models.CharField(max_length=80)
    description = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["code"]

    def __str__(self) -> str:
        return self.name


class Department(models.Model):
    name = models.CharField(max_length=120, unique=True)
    code = models.CharField(max_length=24, unique=True)
    description = models.TextField(blank=True, default="")
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def save(self, *args, **kwargs):
        self.code = self.code.strip().upper()
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.name


class UserManager(BaseUserManager):
    def create_user(self, email: str, password: str | None = None, **extra_fields):
        if not email:
            raise ValueError("Email address is required.")
        email = self.normalize_email(email).lower()
        user = self.model(email=email, **extra_fields)
        if password:
            user.set_password(password)
        else:
            user.set_unusable_password()
        user.save(using=self._db)
        return user

    def create_superuser(self, email: str, password: str | None = None, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        extra_fields.setdefault("is_active", True)
        if not extra_fields.get("role"):
            role, _ = UserRole.objects.get_or_create(
                code=UserRole.Code.ADMIN,
                defaults={"name": "System Administrator"},
            )
            extra_fields["role"] = role
        return self.create_user(email=email, password=password, **extra_fields)


class User(AbstractBaseUser, PermissionsMixin):
    email = models.EmailField(unique=True, max_length=254)
    full_name = models.CharField(max_length=150)
    role = models.ForeignKey(UserRole, on_delete=models.PROTECT, related_name="users")
    department = models.ForeignKey(
        Department,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="members",
    )
    phone = models.CharField(max_length=40, blank=True, default="")
    job_title = models.CharField(max_length=120, blank=True, default="")
    is_active = models.BooleanField(default=True, db_index=True)
    is_staff = models.BooleanField(default=False)
    mfa_enabled = models.BooleanField(default=False)
    mfa_secret = models.CharField(max_length=64, blank=True, default="")
    date_joined = models.DateTimeField(default=timezone.now)

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["full_name"]

    objects = UserManager()

    class Meta:
        ordering = ["full_name", "email"]
        indexes = [
            models.Index(fields=["email"]),
            models.Index(fields=["role", "is_active"]),
        ]

    def clean(self) -> None:
        super().clean()
        if self.email:
            self.email = self.email.strip().lower()

    def save(self, *args, **kwargs):
        if self.email:
            self.email = self.email.strip().lower()
        super().save(*args, **kwargs)

    @property
    def role_code(self) -> str:
        return self.role.code if self.role_id else ""

    @property
    def is_admin(self) -> bool:
        return self.is_superuser or self.role_code == UserRole.Code.ADMIN

    @property
    def is_manager(self) -> bool:
        return self.role_code == UserRole.Code.IT_MANAGER

    @property
    def is_engineer(self) -> bool:
        return self.role_code == UserRole.Code.ENGINEER

    @property
    def is_employee(self) -> bool:
        return self.role_code == UserRole.Code.EMPLOYEE

    def __str__(self) -> str:
        return f"{self.full_name} ({self.email})"


class Skill(models.Model):
    name = models.CharField(max_length=80, unique=True)
    slug = models.SlugField(max_length=80, unique=True)
    category = models.CharField(max_length=80, blank=True, default="Infrastructure")
    description = models.TextField(blank=True, default="")

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class EngineerProfile(models.Model):
    class Specialisation(models.TextChoices):
        NETWORKING = "NETWORKING", "Networking"
        HARDWARE = "HARDWARE", "Hardware Support"
        SOFTWARE = "SOFTWARE", "Software Support"
        SERVER_ADMIN = "SERVER_ADMIN", "Server Administration"
        PRINTER = "PRINTER", "Printer Support"
        INFRASTRUCTURE = "INFRASTRUCTURE", "Infrastructure Support"

    class Availability(models.TextChoices):
        AVAILABLE = "AVAILABLE", "Available"
        BUSY = "BUSY", "Busy"
        ON_LEAVE = "ON_LEAVE", "On Leave"
        OFFLINE = "OFFLINE", "Offline"

    class OnCallTier(models.TextChoices):
        PRIMARY = "PRIMARY", "Primary On-Call"
        SECONDARY = "SECONDARY", "Secondary Escalation"
        NONE = "NONE", "Standard Shift"

    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="engineer_profile")
    specialisation = models.CharField(
        max_length=32,
        choices=Specialisation.choices,
        default=Specialisation.INFRASTRUCTURE,
    )
    availability = models.CharField(
        max_length=20,
        choices=Availability.choices,
        default=Availability.AVAILABLE,
        db_index=True,
    )
    active_workload = models.PositiveIntegerField(default=0)
    max_workload = models.PositiveIntegerField(default=5, validators=[MinValueValidator(1), MaxValueValidator(50)])
    on_call = models.BooleanField(default=False)
    on_call_tier = models.CharField(max_length=20, choices=OnCallTier.choices, default=OnCallTier.NONE)
    shift_start = models.TimeField(null=True, blank=True)
    shift_end = models.TimeField(null=True, blank=True)
    skills = models.ManyToManyField(Skill, through="EngineerSkill", related_name="engineers")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["user__full_name"]

    @property
    def utilization_pct(self) -> float:
        if self.max_workload <= 0:
            return 100.0
        return round(min(100.0, (self.active_workload / self.max_workload) * 100.0), 1)

    def __str__(self) -> str:
        return f"{self.user.full_name} [{self.specialisation}]"


class EngineerSkill(models.Model):
    engineer = models.ForeignKey(EngineerProfile, on_delete=models.CASCADE, related_name="engineer_skills")
    skill = models.ForeignKey(Skill, on_delete=models.CASCADE, related_name="skill_assignments")
    proficiency = models.PositiveSmallIntegerField(
        default=3,
        validators=[MinValueValidator(1), MaxValueValidator(5)],
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["engineer", "skill"], name="uniq_engineer_skill"),
        ]
        ordering = ["-proficiency", "skill__name"]

    def __str__(self) -> str:
        return f"{self.engineer.user.full_name} - {self.skill.name} ({self.proficiency}/5)"
