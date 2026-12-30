"""Regras puras: sem banco nem requisição."""

from datetime import datetime

MAX_NAME_LENGTH = 60
MAX_COMMUNITIES_AS_OWNER = 5
# Comunidades ativas (criadas ou entradas) por conta (P-21).
MAX_COMMUNITIES_PER_ACCOUNT = 20
# Itens por página de `GET /api/communities/` (P-21).
COMMUNITY_PAGE_SIZE = 10
# Base64url de `<data ISO>|<pk>`: de 36 caracteres (segundos, pk de 1 dígito) a 70
# (microssegundos e pk de 19 dígitos).
COMMUNITY_CURSOR_MAX_LENGTH = 200
MAX_MEMBERS = 50

MAX_ACTIVE_INVITES = 10
# Convites mortos (revogado, vencido ou esgotado) que `create_invite` mantém por comunidade
# (P-23). Em regime, depois de uma poda, pode haver até
# `MAX_DEAD_INVITES + MAX_ACTIVE_INVITES` mortos: os ativos que morrem depois não passam pela
# poda. Um legado com 10 ativos só é podado quando uma criação abre vaga de convite utilizável.
MAX_DEAD_INVITES = 50
# Lotes do DELETE da poda: limita a lista de pks e o `IN` mesmo com legado grande (P-23).
DEAD_INVITE_PRUNE_BATCH = 100
DEFAULT_INVITE_DAYS = 7
MAX_INVITE_DAYS = 30
DEFAULT_INVITE_USES = 10
MAX_INVITE_USES = 50


def can_create_community(owned: int) -> bool:
    return owned < MAX_COMMUNITIES_AS_OWNER


def can_be_in_community(memberships: int) -> bool:
    return memberships < MAX_COMMUNITIES_PER_ACCOUNT


def can_create_invite(active: int) -> bool:
    return active < MAX_ACTIVE_INVITES


def has_room(members: int) -> bool:
    return members < MAX_MEMBERS


def is_revoked(revoked_at: datetime | None) -> bool:
    return revoked_at is not None


def is_expired(expires_at: datetime, now: datetime) -> bool:
    """O instante do vencimento já não vale."""
    return now >= expires_at


def is_used_up(uses: int, max_uses: int) -> bool:
    return uses >= max_uses


def continues_since(joined_at: datetime, since: datetime) -> bool:
    """O pertencimento atual já valia em `since` (P-32).

    A linha de `Membership` é apagada em toda saída e recriada com `joined_at` novo na volta;
    por isso `joined_at <= since` só vale para quem não saiu desde então. Depende do relógio da
    aplicação (`auto_now_add`): recuo de relógio entre a criação e a volta é limite conhecido.
    """
    return joined_at <= since
