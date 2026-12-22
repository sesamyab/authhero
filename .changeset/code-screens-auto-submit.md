---
"authhero": patch
---

Use the segmented CODE field on every u2 code screen (email/SMS OTP, MFA challenges and enrollment, email verification, account security and the reset-password code), so a full code auto-submits like the classic login did. The reset-password code keeps a manual submit, since the new password follows it, and so do the MFA challenges while they offer "remember this browser", so the box can be ticked after typing the code. The branding preview's OTP and MFA samples use the same field.
