"""O que as comunidades avisam a quem depende delas, sem conhecer quem é."""

from django.dispatch import Signal

# Enviado depois de apagar um pertencimento, com a comunidade travada e na mesma transação.
# Leva só `community_id`. Quem recebe e falha desfaz a saída inteira (`send`, não `send_robust`).
membership_removed = Signal()
