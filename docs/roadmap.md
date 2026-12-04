# Roadmap inicial

O primeiro incremento de produto valida identidade e acesso no Discourse sem cobrança automatizada. Os itens abaixo são trabalho futuro; o scaffold não comprova que o Porto roda na Azion.

## Spikes em ordem

1. **Next.js + OpenNext + Azion.** Validar o deploy do scaffold com rota dinâmica, assets e propagação de cookies. Registrar limites observados e as regras de cache relevantes.
2. **Turso/libSQL + Drizzle.** Validar migrations e leitura, escrita e operações atômicas via HTTP no runtime alvo. Confirmar que a persistência sobrevive à troca de instância. Validar também um caminho de instalação não dependente do serviço gerenciado.
3. **Better Auth.** Prototipar cadastro, login, logout e sessão persistida. Confirmar o comportamento de cookies, expiração e invalidação no ambiente alvo.
4. **Provedor OIDC.** Prototipar cadastro de client, discovery, JWKS com chaves persistidas e Authorization Code Flow com um client local. Confirmar que, mesmo com consumo concorrente de um código de uso único, apenas uma troca é aceita.
5. **Discourse.** Validar cedo o login e a leitura de identidade. Depois, confirmar o mapeamento para grupos e o comportamento quando o acesso muda; não presumir que a integração nativa aplique claims customizadas.

## Critério de aceite do MVP

- Um administrador gerencia membros, grupos, roles, entitlements e clients OIDC.
- Um membro autorizado entra no Discourse com a conta Porto e acessa a área privada prevista.
- Um membro sem a permissão não acessa essa área. O teste confirma a autorização no Discourse, não só o conteúdo das claims.

## Trilha de projeto

- [ ] Verificar e reservar domínio e handles de Porto (GitHub, X e Instagram).
- [ ] Criar ou publicar o repositório na organização `obg-lab`.
- [ ] Definir licença (AGPLv3 ou Apache 2.0 são opções) e decidir separadamente se haverá um modelo open-core.
- [ ] Registrar ADRs sobre persistência, modelo de acesso, runtime/deploy e provedor OIDC à medida que as decisões forem confirmadas.
- [ ] Definir os primeiros componentes e tokens white-label a partir da [direção visual](design-system.md).
- [ ] Publicar guias de instalação, deploy e integração com Discourse depois de reproduzir os passos.
