"""O que as comunidades avisam a quem depende delas, sem conhecer quem é."""

from django.dispatch import Signal

# Enviado depois de apagar um pertencimento, com a comunidade travada e na mesma transação.
# Leva `community_id` e `account_id`. Quem recebe e falha desfaz a saída inteira (`send`, não
# `send_robust`).
membership_removed = Signal()
# Quem recebe só escreve no banco: nada de rede, e nada de travar convite ou conta, porque a
# comunidade já está travada e a ordem das travas é a contrária.
