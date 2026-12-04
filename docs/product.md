# Produto e contexto

**Porto** é o nome oficial do projeto. O objetivo é construir uma camada open source, self-hosted e white-label de identidade e acesso para creators, comunidades técnicas, escolas independentes e negócios de conteúdo recorrente.

O Porto deve saber quem é o membro, como ele autentica, quais acessos possui e quais aplicações podem confiar nessa identidade. Cada integração recebe apenas as claims necessárias. O Porto centraliza essas decisões sem substituir as ferramentas em que as pessoas conversam, estudam e publicam.

## Como chegamos aqui

A pesquisa começou com a busca de uma alternativa ao Circle, de código aberto e self-hosted, inicialmente com Next.js e PostgreSQL. Construir fórum, LMS, CMS e área de membros juntos aumentaria o escopo sem validar a proposta principal. A direção passou a ser integrar ferramentas especializadas: Discourse para comunidade, Moodle ou Frappe LMS para cursos e opções como Ghost, WordPress ou Payload para conteúdo.

Keycloak foi avaliado e descartado como produto-base: o Porto deve oferecer sua própria experiência de membros e administração, preservando a interoperabilidade com OIDC/OAuth2. Isso não implica escrever um provedor de protocolo do zero.

## MVP

- Cadastro, login e sessões de membros.
- Painel administrativo para gerenciar membros, grupos, roles e entitlements.
- Atribuição manual de acesso; sem dependência de cobrança automatizada.
- Cadastro de clients OIDC e login federado com Discourse como primeira integração.
- Validação de deploy serverless na Azion e de persistência com Turso/libSQL.

O MVP cumpre sua proposta quando um administrador concede acesso, o membro entra no Discourse com sua conta Porto e o Discourse aplica o acesso esperado. Receber claims e aplicar autorização são verificações distintas.

Ficam fora do MVP: fórum, LMS ou CMS próprios, marketplace de integrações, multi-tenancy avançado, billing complexo, automações visuais, analytics avançado e app mobile.

## Histórico de nomes

`MemberOS` já aparecia em repositórios GitHub. `GuildPass` foi descartado por histórico de app, domínios e handles ocupados. `FellowGate` foi a escolha anterior por comunicar acesso e comunidade.

Na pesquisa da época, os domínios `fellowgate.com`, `fellowgate.net` e `fellowgate.club` retornaram 404 via RDAP; `x.com/fellowgate` também retornou 404. Não foram encontrados repositórios GitHub com esse nome na consulta, e a verificação do Instagram foi inconclusiva. Esses sinais históricos não comprovam disponibilidade atual, não valem para Porto e não substituem registro de domínio, handle ou marca.
