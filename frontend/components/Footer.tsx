import Link from "next/link";

const COLUMNS = [
  {
    title: "City",
    links: [
      { href: "/shop", label: "Shop", testid: "footer-shop-link" },
      { href: "/collections/core", label: "Core", testid: "footer-core-link" },
    ],
  },
  {
    title: "Customer care",
    links: [
      { href: "/shipping", label: "Shipping", testid: "footer-shipping-link" },
      { href: "/returns", label: "Returns", testid: "footer-returns-link" },
      { href: "/contact", label: "Contact", testid: "footer-contact-link" },
      { href: "/affiliates", label: "Become an Affiliate", testid: "footer-affiliates-link" },
    ],
  },
  {
    title: "Legal",
    links: [
      { href: "/terms", label: "Terms", testid: "footer-terms-link" },
      { href: "/privacy", label: "Privacy", testid: "footer-privacy-link" },
    ],
  },
];

export function Footer() {
  return (
    <footer
      data-testid="site-footer"
      className="relative overflow-hidden border-t border-graphite bg-bg"
    >
      <div className="px-4 pt-14 sm:px-8 sm:pt-20 lg:px-12">
        <div className="flex flex-col justify-between gap-10 sm:gap-16 lg:flex-row">
          <div className="max-w-sm">
            <p className="flex items-center gap-2 font-display text-2xl uppercase text-bone">
              <span aria-hidden className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-bone" />
              Lock City<sup className="text-[10px]">®</sup>
            </p>
            <p className="mt-4 text-xs leading-6 text-steel">
              A digital place. Collections are districts. Products are objects.
              Locked in with your purpose, your craft, your people, your city.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-x-8 gap-y-8 sm:grid-cols-3 sm:gap-12">
            {COLUMNS.map((col) => (
              <div key={col.title}>
                <h3 className="text-[10px] uppercase tracking-[0.3em] text-steel">
                  {col.title}
                </h3>
                <ul className="mt-5 space-y-3">
                  {col.links.map((link) => (
                    <li key={link.label}>
                      <Link
                        href={link.href}
                        data-testid={link.testid}
                        className="link-line text-xs uppercase tracking-[0.2em] text-bone/80 transition-colors hover:text-bone"
                      >
                        {link.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="select-none px-2 pt-10 sm:pt-16" aria-hidden>
        <p className="whitespace-nowrap text-center font-display text-[16vw] uppercase leading-[0.85] tracking-tight text-graphite/60">
          Locked in
        </p>
      </div>

      <div className="flex flex-col items-start justify-between gap-2 border-t border-graphite px-4 py-4 text-[9px] uppercase tracking-[0.25em] text-steel sm:flex-row sm:items-center sm:px-8 sm:py-6 lg:px-12">
        <span>© 2026 Lock City</span>
        <span className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-5">
          <span>The city is alive</span>
          <span className="text-steel/60">Powered by Blueether</span>
        </span>
      </div>
    </footer>
  );
}
