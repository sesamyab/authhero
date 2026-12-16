import { Head } from "vite-react-ssg";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Link } from "react-router-dom";
import FadeIn from "@/components/FadeIn";
import GridBackground from "@/components/GridBackground";
import { LEGAL_EMAIL } from "@/lib/links";
import { formatDate } from "@/lib/format";

interface LegalPageProps {
  title: string;
  description: string;
  // ISO date (YYYY-MM-DD) the document last changed.
  updated: string;
  content: string;
}

const LegalPage = ({
  title,
  description,
  updated,
  content,
}: LegalPageProps) => (
  <main>
    <Head>
      <title>{`${title} · AuthHero`}</title>
      <meta name="description" content={description} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
    </Head>

    <GridBackground>
      <section className="container pt-16 pb-10 md:pt-24 md:pb-12 max-w-2xl">
        <FadeIn>
          <h1 className="text-3xl md:text-4xl font-semibold leading-tight tracking-tight">
            {title}
          </h1>
          <p className="mt-3 text-sm text-muted-foreground">
            Last updated {formatDate(updated)}
          </p>
        </FadeIn>
      </section>
    </GridBackground>

    <article className="container pb-24 max-w-2xl">
      <div className="prose prose-neutral max-w-none prose-headings:font-semibold prose-headings:tracking-tight prose-a:text-foreground prose-a:font-normal">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            // Keep in-site links client-side; everything else opens normally.
            a: ({ href = "", children }) =>
              href.startsWith("/") ? (
                <Link to={href}>{children}</Link>
              ) : (
                <a href={href}>{children}</a>
              ),
          }}
        >
          {content.replaceAll("{{email}}", LEGAL_EMAIL)}
        </ReactMarkdown>
      </div>
    </article>
  </main>
);

export default LegalPage;
