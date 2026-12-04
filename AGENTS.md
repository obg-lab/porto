# Porto — contexto para trabalhar no projeto

- Comece pelo [README](README.md) e pelo [documento de produto](docs/product.md) para entender o escopo.
- Consulte [arquitetura](docs/architecture.md) para distinguir decisões de hipóteses e [roadmap](docs/roadmap.md) antes de iniciar um spike. Para trabalho de interface, leia a [direção visual](docs/design-system.md).
- Porto conecta ferramentas externas por identidade e acesso. Não implemente fórum, LMS, CMS, cobrança automatizada ou multi-tenancy avançado como parte do primeiro MVP.
- Preserve a separação lógica entre autenticação, administração e OIDC, sem criar apps ou serviços vazios. Uma instalação atende uma comunidade no MVP.
- Mantenha Turso/libSQL como único dialeto do MVP. Não anuncie suporte a outros bancos, deploy ou self-hosting sem validação.
- README público em inglês; documentação de trabalho em português. Registre decisões duráveis em ADRs com contexto, alternativas e consequências; não marque experimentos como concluídos sem evidência.
- Para mudanças no scaffold, use os comandos existentes no `package.json`; `pnpm lint` roda a checagem estática. Não inclua segredos, credenciais ou dados reais de membros em código, exemplos ou logs.
