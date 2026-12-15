---
"authhero": patch
---

Keep the language picker hidden in browsers without the Popover API (such as Chrome 109 on Windows 7/8.1). The fix in `@authhero/widget@0.45.7` did not reach `/u2` pages, because `authhero` inlines `@authhero/widget/page-chrome` into its own build and was not republished.
