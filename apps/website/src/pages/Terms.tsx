import LegalPage from "@/components/LegalPage";
import content from "@/content/legal/terms.md?raw";

const Terms = () => (
  <LegalPage
    title="Terms and Conditions"
    description="The terms that apply to the AuthHero website and the hosted AuthHero service, provided by Sesamy AB."
    updated="2026-12-16"
    content={content}
  />
);

export default Terms;
