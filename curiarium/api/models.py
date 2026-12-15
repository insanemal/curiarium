import uuid
from typing import Optional

from sqlmodel import Field, SQLModel


class Folder(SQLModel, table=True):
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  name: str
  tags_json: str = Field(default="[]")
  parent_id: Optional[str] = Field(default=None, foreign_key="folder.id")
  storage_path: Optional[str] = None


class Asset(SQLModel, table=True):
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  name: str = Field(default="")
  filename: str
  mime: str
  size: int
  tags_json: str = Field(default="[]")
  title: Optional[str] = None
  notes: Optional[str] = None
  creator: Optional[str] = None
  collection: Optional[str] = None
  folder_id: Optional[str] = None
  source_path: Optional[str] = None
  storage_path: Optional[str] = None
  supporting_file_count: int = Field(default=0)
  prepared_file_id: Optional[str] = None
  prepared_metadata_json: Optional[str] = None
  missing_since: Optional[str] = None
  disk_mtime: Optional[int] = None
  is_reference: int = 0
  thumb_version: int = Field(default=0)
  # A username SNAPSHOT, not a foreign key: audit.AuditEvent.actor is copied the
  # same way, so a renamed or deleted user cannot turn an old row anonymous.
  created_by: Optional[str] = None
  # Which door the row came through; NULL only on pre-014 rows.
  created_via: Optional[str] = None


class AssetFile(SQLModel, table=True):
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  asset_id: str = Field(foreign_key="asset.id", index=True)
  filename: str
  mime: str
  size: int = Field(default=0)
  role: str = Field(default="supporting", index=True)
  position: int = Field(default=0)
  storage_path: str
  metadata_json: Optional[str] = None


class AppConfig(SQLModel, table=True):
  key: str = Field(primary_key=True)
  value: str


# users and sessions are created by migration 005; these classes only describe
# them for typed queries and must never create tables themselves.
class User(SQLModel, table=True):
  __tablename__ = "users"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  username: str
  email: Optional[str] = None
  password_hash: Optional[str] = None
  role: str = Field(default="viewer")
  disabled: int = Field(default=0)
  # Migration 012: the TOTP seed is AES-256-GCM ciphertext (base64), never a
  # digest, because HOTP must feed the raw seed to HMAC. `totp_last_step` is the
  # last matched TOTP counter burned, so one guarded UPDATE enforces single use.
  totp_secret: Optional[str] = None
  totp_enrolled_at: Optional[str] = None
  totp_last_step: Optional[int] = None
  created_at: str
  updated_at: str


class UserSession(SQLModel, table=True):
  __tablename__ = "sessions"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  user_id: Optional[str] = Field(default=None, foreign_key="users.id")
  username: str
  kind: str = Field(default="password")
  refresh_token_hash: str
  device: Optional[str] = None
  user_agent: Optional[str] = None
  client_ip: Optional[str] = None
  created_at: int
  last_used_at: int
  access_expires_at: int
  refresh_expires_at: int
  revoked_at: Optional[int] = None
  # Migration 011 keeps exactly one superseded refresh hash so a tab can
  # survive one rotation; the column is not unique because it only ever holds
  # a hash that has already been replaced.
  previous_refresh_token_hash: Optional[str] = None
  rotated_at: Optional[int] = None
  # Migration 012: per-session, not per-user, so a password or OIDC login is
  # born without a second factor and step-up upgrades exactly this session.
  mfa_verified_at: Optional[int] = None


# audit_events is created by migration 006; this class only describes it for
# typed queries and must never create the table itself (nothing in this app
# calls create_all). The append-only guarantee lives in the table's triggers.
class AuditEvent(SQLModel, table=True):
  __tablename__ = "audit_events"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  created_at: str
  actor: str
  actor_user_id: Optional[str] = None
  actor_role: str
  actor_kind: str
  action: str
  target: str
  detail_json: Optional[str] = None
  request_id: str
  method: str
  path: str


# mfa_recovery_codes is created by migration 012; this class only describes it
# for typed queries and must never create the table itself. One row per code is
# what makes "consume once" a single guarded UPDATE instead of a JSON rewrite.
class MfaRecoveryCode(SQLModel, table=True):
  __tablename__ = "mfa_recovery_codes"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  user_id: str = Field(foreign_key="users.id", index=True)
  code_hmac: str
  created_at: str
  used_at: Optional[int] = None


# project and project_asset are created by migration 007; these classes only
# describe them for typed queries and must never create tables (nothing in this
# app calls create_all).
class Project(SQLModel, table=True):
  __tablename__ = "project"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  name: str
  description: Optional[str] = None
  creator: Optional[str] = None
  source_url: Optional[str] = None
  licence: Optional[str] = None
  licence_url: Optional[str] = None
  # Migration 019. The catalogue systems a project's contents are compatible
  # with the catalogue lines THIS library recognises, as a JSON array TEXT column: the
  # field is
  # MULTI-VALUED and deliberately NOT in `metadata_json`, which documents itself
  # as the print-settings object and carries the `_bundle` marker.
  systems_json: str = Field(default="[]")
  origin: str = Field(default="own")
  cover_asset_id: Optional[str] = Field(default=None, foreign_key="asset.id")
  owner_id: Optional[str] = Field(default=None, foreign_key="users.id")
  metadata_json: str = Field(default="{}")
  created_at: str
  updated_at: str


class ProjectAsset(SQLModel, table=True):
  __tablename__ = "project_asset"
  project_id: str = Field(primary_key=True, foreign_key="project.id")
  asset_id: str = Field(primary_key=True, foreign_key="asset.id", index=True)
  role: str = Field(default="member")
  position: int = Field(default=0)
  added_at: str


# oidc_identities is created by migration 010; this class only describes it for
# typed queries and must never create the table itself. The unique (issuer,
# subject) index is the only thing that binds a provider principal to an
# account: matching on username or email instead would be an account-takeover
# path, so there is deliberately no other lookup key.
class OidcIdentity(SQLModel, table=True):
  __tablename__ = "oidc_identities"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  issuer: str
  subject: str
  user_id: str = Field(foreign_key="users.id", index=True)
  created_at: str


# operation, operation_step and operation_lock are created by migration 015;
# these classes only describe them for typed queries and must never create the
# tables themselves (nothing in this app calls create_all). `step_index` is not
# called `index` because `index` is an SQLite keyword; `undo_state` defaults to
# 'none' exactly as the DDL does.
class Operation(SQLModel, table=True):
  __tablename__ = "operation"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  workflow: str
  target: str
  plan_json: str
  plan_digest: str
  idempotency_key: str
  status: str
  submitted_by: str
  submitted_by_id: Optional[str] = None
  request_id: str
  created_at: str
  started_at: Optional[str] = None
  finished_at: Optional[str] = None
  error: Optional[str] = None
  undo_state: str = Field(default="none")
  superseded_by: Optional[str] = None
  # Migration 024: an acknowledgement is a FACT, not a deletion. Both columns stay
  # NULL until a contributor acknowledges the finished operation, and the row keeps
  # its error, its finished_at and its steps for ever. `acknowledged_by` is a
  # username SNAPSHOT (no foreign key), mirroring `VocabularyMaker.decided_by` and
  # `audit.AuditEvent.actor`, so a deleted user cannot make the fact anonymous.
  acknowledged_at: Optional[str] = None
  acknowledged_by: Optional[str] = None


class OperationStep(SQLModel, table=True):
  __tablename__ = "operation_step"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  operation_id: str = Field(foreign_key="operation.id")
  step_index: int
  op: str
  args_json: str = Field(default="{}")
  status: str
  result_json: Optional[str] = None
  error: Optional[str] = None
  started_at: Optional[str] = None
  finished_at: Optional[str] = None


class OperationLock(SQLModel, table=True):
  __tablename__ = "operation_lock"
  path: str = Field(primary_key=True)
  operation_id: str = Field(foreign_key="operation.id")
  created_at: str


# move_ledger is created by migration 016; this class only describes it for
# typed queries and must never create the table itself (nothing in this app
# calls create_all). `applied`/`undone` are 0/1 flags, not a status vocabulary:
# there are exactly two edges. `landed` is how far a stopped run got.
class MoveLedger(SQLModel, table=True):
  __tablename__ = "move_ledger"
  id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
  intent: str
  key: str
  pairs_json: str
  landed: int = Field(default=0)
  applied: int = Field(default=0)
  undone: int = Field(default=0)
  superseded_by: Optional[str] = None
  created_at: str


# maker and system are created by migration 022; these classes only describe them for
# typed queries and must never create the tables themselves (nothing in this app calls
# create_all). A row is a DECISION about THIS library's vocabulary, which is why it is
# data and not a constant: `status` is the operator's answer, `canonical_name` is the
# spelling they chose (unique NOCASE), and `system.maker_id` records which maker
# publishes a product line when they have said so.
#
# Migration 023 adds the STORED impact and rank of each row, so the review queue pages
# in SQL instead of recomputing placement for every name on the request thread. The
# three `impact_*` scalars are the whole wire payload (a JSON blob could not be ordered
# or paged without loading every row); `impact_as_of` NULL with the four stamps empty
# means NEVER COMPUTED; `rank_points`/`rank_stamp` are the same answer for the default
# `order=rank`. Stamps are compared on read and never repaired there.
class VocabularyMaker(SQLModel, table=True):
  __tablename__ = "maker"
  id: Optional[int] = Field(default=None, primary_key=True)
  name: str
  canonical_name: str
  aliases_json: str = Field(default="[]")
  status: str = Field(default="suggested")
  evidence_json: str = Field(default="[]")
  witness_rows: int = Field(default=0)
  decided_by: Optional[str] = None
  decided_at: Optional[str] = None
  impact_rows: int = Field(default=0)
  impact_moves: int = Field(default=0)
  impact_bytes: int = Field(default=0)
  impact_as_of: Optional[str] = None
  impact_vocab_revision: int = Field(default=0)
  impact_system_vocab_revision: int = Field(default=0)
  impact_rule_stamp: str = Field(default="")
  impact_facts_fingerprint: str = Field(default="")
  rank_points: int = Field(default=0)
  rank_stamp: str = Field(default="")


class VocabularySystem(SQLModel, table=True):
  __tablename__ = "system"
  id: Optional[int] = Field(default=None, primary_key=True)
  name: str
  canonical_name: str
  aliases_json: str = Field(default="[]")
  status: str = Field(default="suggested")
  evidence_json: str = Field(default="[]")
  witness_rows: int = Field(default=0)
  decided_by: Optional[str] = None
  decided_at: Optional[str] = None
  maker_id: Optional[int] = Field(default=None, foreign_key="maker.id")
  impact_rows: int = Field(default=0)
  impact_moves: int = Field(default=0)
  impact_bytes: int = Field(default=0)
  impact_as_of: Optional[str] = None
  impact_vocab_revision: int = Field(default=0)
  impact_system_vocab_revision: int = Field(default=0)
  impact_rule_stamp: str = Field(default="")
  impact_facts_fingerprint: str = Field(default="")
  rank_points: int = Field(default=0)
  rank_stamp: str = Field(default="")
