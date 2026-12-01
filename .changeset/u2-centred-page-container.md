---
"@authhero/widget": minor
"authhero": minor
---

Render the `/u2` login widget inside a centred page container, matching `/u`. The widget now sits in a `.ah-page` column (max 1295px, 4rem gutters from 640px) and `page_layout` only aligns the card inside it, so `left`/`right` no longer glue the card to the viewport edge on wide screens (the 80px body offset is gone). The corner chips follow the column's corners once the viewport is wider than it. `center` and the mobile layouts are unchanged.

Custom body-fragment templates are now wrapped in `.ah-page` instead of being direct children of `<body>`: tenant CSS using `body > …` selectors should target `.ah-page > …` instead. Full-document templates are not wrapped and can opt in by using the `ah-page` class.
