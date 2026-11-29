---
"authhero": minor
---

Custom Token Exchange issues a refresh token when the request asks for the `offline_access` scope, as on Auth0. The refresh token keeps the audience, scope and organization of the exchange and is not tied to a browser session. It can be exchanged for a session transfer token, which gives a user who came in through Custom Token Exchange an AuthHero browser session without a login page.
