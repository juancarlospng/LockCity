import { AffiliateApplicationForm } from "@/components/AffiliateApplicationForm";
import { affiliateApplicationsEnabled } from "@/lib/affiliate-applications";
import { pageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata = pageMetadata({
  title: "Lock City Programs",
  description: "Apply to join Lock City Programs and build the city with us.",
  path: "/programs",
});

export default async function ProgramsPage() {
  const submissionsEnabled = await affiliateApplicationsEnabled();
  return (
    <div className="min-h-screen border-b border-graphite pt-24 sm:pt-28">
      <section className="border-b border-graphite px-4 py-14 sm:px-8 sm:py-20 lg:px-12">
        <p className="text-[10px] uppercase tracking-[0.32em] text-steel">Lock City Programs</p>
        <h1 className="mt-5 max-w-5xl font-display text-[clamp(4.25rem,12vw,10rem)] uppercase leading-[0.82] tracking-[-0.035em] text-bone">
          Build the city with us.
        </h1>
        <div className="mt-10 grid gap-8 border-t border-graphite pt-8 lg:grid-cols-2">
          <p className="max-w-xl text-sm leading-7 text-steel">
            Lock City Programs brings together creators and communities whose point of view moves culture forward.
            Apply below. Every application is reviewed by the Lock City team.
          </p>
          <div className="grid grid-cols-3 gap-px bg-graphite text-[10px] uppercase tracking-[0.18em] text-steel">
            {[["01", "Apply"], ["02", "Review"], ["03", "Build"]].map(([n, label]) => (
              <div className="bg-bg p-4 sm:p-5" key={n}><span className="block text-bone">{n}</span><span className="mt-3 block">{label}</span></div>
            ))}
          </div>
        </div>
      </section>
      <section className="grid lg:grid-cols-[minmax(240px,.7fr)_minmax(0,1.3fr)]">
        <aside className="border-b border-graphite px-4 py-10 sm:px-8 lg:border-b-0 lg:border-r lg:px-12 lg:py-16">
          <p className="text-[10px] uppercase tracking-[0.3em] text-steel">Apply to Join</p>
          <p className="mt-5 max-w-sm text-xs leading-6 text-steel">Required fields are marked. Provide at least one channel where you plan to introduce Lock City.</p>
        </aside>
        <div className="px-4 py-10 sm:px-8 lg:px-12 lg:py-16">
          <AffiliateApplicationForm submissionsEnabled={submissionsEnabled} />
        </div>
      </section>
    </div>
  );
}
