# Arquitetura e stack

## Decisões e hipóteses

| Tema | Direção inicial |
| --- | --- |
| Persistência | **Turso/libSQL** é o banco do MVP. PostgreSQL deixa de ser requisito. Um único dialeto e um conjunto de migrations. |
| Camada de dados | **Drizzle** é a escolha inicial. Validar o driver HTTP e as operações atômicas necessárias no runtime alvo. |
| Web | Next.js, TypeScript e Tailwind CSS partem do scaffold atual. |
| Deploy | OpenNext/Azion é o primeiro alvo de validação. Evitar depender de processos long-running e validar separadamente uma opção self-hosted sem Azion. |
| Autenticação | Better Auth é candidato para identidade, sessões e contas. Adoção depende de validar o runtime e a persistência. |
| Federação | Avaliar primeiro um provedor OIDC maduro no runtime alvo. Um módulo próprio não é a escolha padrão. |
| Instalação | Uma instalação por comunidade. Sem multi-tenancy completo no MVP. |

[libSQL](https://github.com/tursodatabase/libsql) deriva de SQLite. Usar HTTP ou Drizzle não torna as migrations portáveis para PostgreSQL. Para self-hosting, ainda é preciso validar instalação, migrations e backup/restauração sem depender de conta em serviço gerenciado.

## Fronteiras do monorepo

O scaffold ainda não é um monorepo. A evolução prevista separa aplicações, serviços e pacotes (`apps/`, `services/`, `packages/`) conforme surjam responsabilidades reais. Auth, Admin e OIDC podem começar no mesmo deploy, com rotas e fronteiras lógicas distintas; a topologia abaixo é uma direção, não uma lista de apps a criar agora.

| Superfície | Responsabilidade e isolamento |
| --- | --- |
| Auth | Cadastro, login, logout e recuperação de conta. Sessões seguras, rate limits e proteção contra abuso. |
| Admin | Membros, grupos, roles, entitlements, clients e integrações. RBAC, MFA para administradores e auditoria das ações sensíveis. |
| OIDC | Discovery, JWKS, autorização, troca de tokens e UserInfo. Não depende do painel Admin estar disponível. |
| Portal do membro (futuro) | Perfil, status de acesso e links para as plataformas integradas; branding próprio da comunidade. |
| Billing (futuro) | Checkout e portal de pagamento. Stripe é candidato inicial; Lemon Squeezy, posterior. Uma falha no billing não deve impedir login. |
| Webhooks e jobs (futuro) | Validar assinaturas, deduplicar eventos e processar tarefas assíncronas com retries, sem depender de um processo permanente no runtime web. |

As fronteiras permitem separar domínios, deploy, logs, cache, firewall, WAF e rate limits quando necessário. Mantenha o issuer canônico e estável desde o primeiro teste com um client externo, independentemente de onde Auth e OIDC forem executados.

## Contrato OIDC a validar

- Discovery: `/.well-known/openid-configuration`; JWKS: `/oauth/jwks.json`.
- Authorization Code Flow: `/oauth/authorize`, `/oauth/token`; UserInfo: `/oauth/userinfo`. Revogação e refresh tokens ficam sujeitos à necessidade validada.
- Discovery e JWKS são públicos e cacheáveis conforme a política de rotação de chaves. Sessão, token e UserInfo não devem usar cache compartilhado. No spike da Azion, confira se a regra genérica do scaffold para arquivos `.json` encaminha corretamente o JWKS dinâmico.
- Use validação estrita de redirect URIs, PKCE e consumo atômico de códigos de uso único. As chaves de assinatura não podem depender da memória de uma instância; a rotação deve preservar a validação de tokens ainda válidos. Não registre tokens, segredos ou códigos nos logs.
- `sub` deve ser estável e não derivar do email. Considere `email`, `email_verified`, `name` e `preferred_username` conforme escopos e necessidade. `roles`, `groups`, `entitlements` e `plan` são claims de negócio, liberadas por client, não emitidas por padrão para todos.

## Domínio e integrações

Separe identidade e sessão (`users`, `accounts`, `sessions`) do vínculo comunitário (`members`) e das regras de acesso (grupos, roles e entitlements). Planos representam ofertas, assinaturas representam estado comercial, e entitlements representam acessos efetivos. Comece com concessões manuais; defina como mudanças comerciais afetam acessos antes de integrar pagamentos. O modelo de relacionamento ainda precisa de ADR próprio.

As regras de acesso devem ser compartilhadas sem depender de uma interface específica. Um snapshot de acesso só entra se a medição justificar. Mapeamento de grupos e particularidades do Discourse devem ficar no adapter da integração, não no núcleo. Moodle e Frappe LMS são candidatos para a segunda fase; WordPress, Ghost e aplicações próprias vêm depois.

Persista eventos de segurança quando a operação exigir auditoria durável. Adie enriquecimento, exportação e envio de emails para fora das rotas críticas de login e token.
