# Direção visual

Porto deve parecer confiável como infraestrutura e acolhedor como a entrada de uma comunidade. A interface pode usar a linguagem de portais, chaves e membros com discrição, sem ilustrar literalmente cada metáfora nem parecer um dashboard SaaS genérico.

## Prioridades

- **Login:** formulário direto, identidade da comunidade visível e estados claros de carregamento, erro e recuperação.
- **Admin:** tabelas legíveis, ações administrativas previsíveis e distinção clara entre role, grupo e entitlement.
- **Acessibilidade:** navegação por teclado, foco visível, contraste adequado e mensagens que não dependam só de cor.
- **White-label:** planejar logo, cor primária, fonte e raio como tokens. Tratar página de login e emails como superfícies de branding, sem exigir todas as opções no MVP.

## Referências, não escolhas

Avaliar shadcn/ui e Radix UI para a base de componentes e Tailwind CSS para a camada visual. Linear e Supabase são referências de clareza e densidade; Clerk, de UX de autenticação; Discourse Admin, de configuração operacional; Stripe Dashboard, de billing e histórico de eventos. Bibliotecas de visualização só entram quando houver dados e perguntas que justifiquem gráficos.

Continuam em aberto: base de componentes própria ou shadcn/ui, tipografia, paleta, modo escuro e quanto da personalização precisa estar no primeiro release.
