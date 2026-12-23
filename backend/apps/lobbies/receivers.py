"""O que o lobby faz quando as comunidades avisam algo."""

import uuid
from typing import Any

from django.dispatch import receiver

from apps.communities.signals import membership_removed

from . import realtime, services


@receiver(membership_removed)
def drop_lobby_left_empty(
    sender: Any, community_id: uuid.UUID, account_id: uuid.UUID, **kwargs: Any
) -> None:
    realtime.notify_removed(community_id, account_id)
    services.drop_empty_lobby(community_id)
