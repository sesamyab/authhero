import LegalPage from "@/components/LegalPage";
import content from "@/content/legal/privacy.md?raw";

const Privacy = () => (
  <LegalPage
    title="Privacy Policy"
    description="How Sesamy AB, the company behind AuthHero, processes personal data on authhero.net and in the hosted AuthHero service."
    updated="2026-12-16"
    content={content}
  />
);

export default Privacy;
