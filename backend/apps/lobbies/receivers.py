"""O que o lobby faz quando as comunidades avisam algo."""

import uuid
from typing import Any

from django.dispatch import receiver

from apps.communities.signals import community_deleted, membership_removed

from . import realtime, services


@receiver(membership_removed)
def on_membership_removed(
    sender: Any, community_id: uuid.UUID, account_id: uuid.UUID, **kwargs: Any
) -> None:
    services.membership_ended(community_id, account_id)


@receiver(community_deleted)
def on_community_deleted(sender: Any, community_id: uuid.UUID, **kwargs: Any) -> None:
    realtime.notify_community_deleted(uuid.uuid4())
