"""O que o lobby faz quando as comunidades avisam algo."""

import uuid
from typing import Any

from django.dispatch import receiver

from apps.communities.signals import membership_removed

from . import services


@receiver(membership_removed)
def on_membership_removed(
    sender: Any, community_id: uuid.UUID, account_id: uuid.UUID, **kwargs: Any
) -> None:
    services.membership_ended(community_id, account_id)
