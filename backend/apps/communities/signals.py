"""O que as comunidades avisam a quem depende delas, sem conhecer quem é."""

from django.dispatch import Signal

# Enviado depois de apagar um pertencimento, com a comunidade travada e na mesma transação.
# Leva `community_id` e `account_id`. Quem recebe e falha desfaz a saída inteira (`send`, não
# `send_robust`).
# Quem recebe só escreve no banco: nada de rede, e nada de travar conta (a conta vem antes da
# comunidade na ordem das travas; travar convite aqui já é a mesma ordem e é seguro).
membership_removed = Signal()
# Enviado dentro da transação depois de apagar a comunidade inteira. Leva `community_id`.
# Quem recebe só avisa o barramento; falha desfaz a exclusão (`send`, não `send_robust`).
community_deleted = Signal()
