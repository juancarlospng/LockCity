import type { WooCountry } from "./checkout-core";
import { WOO_ADDRESS_LOCALE, WOO_STATES } from "./woocommerce-address-data";

// ISO 3166-1 alpha-2 identifiers are presentation data only. WooCommerce still
// validates whether an address is serviceable and is the only source of rates.
const ISO_COUNTRY_CODES = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`;

function comparableRegion(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase();
}

export function normalizeRegionCode(countries: WooCountry[], countryCode: string, value: string): string {
  const entered = value.trim();
  if (!entered) return "";
  const country = countries.find((entry) => entry.code === countryCode);
  const states = country?.states ?? [];
  if (country?.stateMode === "none") return "";
  if (country?.stateMode !== "select") return entered;
  const comparable = comparableRegion(entered);
  const match = states.find((state) => state.code.toLocaleLowerCase() === comparable
    || comparableRegion(state.name) === comparable);
  return match?.code ?? "";
}

export function fallbackCountries(): WooCountry[] {
  const displayNames = new Intl.DisplayNames(["en"], { type: "region" });
  return ISO_COUNTRY_CODES.split(" ").map((code): WooCountry => {
    const stateDefinition = WOO_STATES[code];
    const locale = WOO_ADDRESS_LOCALE[code] ?? {};
    const states = (stateDefinition ?? []).map(([stateCode, name]) => ({ code: stateCode, name }));
    const explicitlyHasNoStates = stateDefinition !== undefined && states.length === 0;
    const stateHidden = locale.stateHidden ?? explicitlyHasNoStates;
    return {
      code,
      name: displayNames.of(code) ?? code,
      states,
      stateMode: stateHidden ? "none" : states.length > 0 ? "select" : "text",
      stateRequired: stateHidden ? false : locale.stateRequired ?? true,
      postcodeRequired: locale.postcodeRequired ?? true,
      postcodeHidden: locale.postcodeHidden ?? false,
    };
  }).sort((left, right) => left.name.localeCompare(right.name));
}
