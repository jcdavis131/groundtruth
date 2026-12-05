import type { PanelId, PersonaId } from "./registry";

export interface GuideStep {
  title: string;
  description: string;
  action: { label: string; panel: PanelId } | { label: string; connect: true };
}

export interface ProfessionalGuide {
  outcome: string;
  steps: readonly [GuideStep, GuideStep, GuideStep];
  apiPath: string;
  apiLabel: string;
  aiPrompt: string;
}

const AUSTIN_MARKET = "/api/economy?op=report&lon=-97.75&lat=30.3";
const TRAVIS_SECTORS = "/api/economy?op=sectors&fips=48453";
const SAN_ANTONIO_WATER = "/api/water?op=report&lon=-98.49&lat=29.42";
const PUBLIC_CATALOG = "/api/catalog";

function connect(description: string): GuideStep {
  return { title: "Bring it into your work", description, action: { label: "Use in your business", connect: true } };
}

function prompt(question: string): string {
  return `${question} Cite the publisher and observation or release date for each value. List missing fields and cite any reason the source gives.`;
}

export const GUIDE_BY_ID: Record<PersonaId, ProfessionalGuide> = {
  realestate: {
    outcome: "Compare county housing and employment trends.",
    steps: [
      {
        title: "Read a county market",
        description: "Open the market report to compare typical home value, rent and local wages for the place under the reticle.",
        action: { label: "Open market report", panel: "market" },
      },
      {
        title: "Screen comparable counties",
        description: "Use the starter screen to compare changes in home values and jobs, then export the rows for review.",
        action: { label: "Open county screener", panel: "screen" },
      },
      connect("Try the Austin report in your own tools or copy a sourced housing research prompt."),
    ],
    apiPath: AUSTIN_MARKET,
    apiLabel: "Austin market report example",
    aiPrompt: prompt("Compare typical home value, rent, and annual job growth in Travis County and Williamson County, Texas, using the latest period available for each measure."),
  },
  economist: {
    outcome: "Track regional indicators and their release dates.",
    steps: [
      {
        title: "Read the latest indicators",
        description: "Open Signals to check the recent labour, housing and freight readings alongside their publishers and reporting periods.",
        action: { label: "Open Signals", panel: "signals" },
      },
      {
        title: "Check the release calendar",
        description: "Open Releases to see when publishers update their data and which reported values changed in the latest release.",
        action: { label: "Open Releases", panel: "releases" },
      },
      connect("Use a county industry mix example to start a reproducible regional brief."),
    ],
    apiPath: TRAVIS_SECTORS,
    apiLabel: "Travis County industry mix example",
    aiPrompt: prompt("Summarize the latest published industry employment for Travis County, Texas, and identify the three largest sectors by covered employment."),
  },
  trader: {
    outcome: "Track published freight and energy indicators.",
    steps: [
      {
        title: "Compare port and border freight",
        description: "Check the combined annual container volume for Los Angeles and Long Beach alongside monthly truck crossings, using each signal's reporting period.",
        action: { label: "Open Signals", panel: "signals" },
      },
      {
        title: "Build a research watchlist",
        description: "Select a port on the globe, then choose Add selected in Watchlists to follow its published updates.",
        action: { label: "Open Watchlists", panel: "watch" },
      },
      connect("Find the catalog's freight collections or copy a prompt for a sourced market brief."),
    ],
    apiPath: PUBLIC_CATALOG,
    apiLabel: "Public data catalog example",
    aiPrompt: prompt("Compare annual container volumes (TEU) for Los Angeles and Long Beach using the latest Bureau of Transportation Statistics reporting year available for both ports, and note any differences in coverage."),
  },
  water: {
    outcome: "Review water conditions and monitor a gauge.",
    steps: [
      {
        title: "Read local water conditions",
        description: "Open the water report to check available gauge readings, reservoir storage, drought class and nearby monitoring wells.",
        action: { label: "Open water report", panel: "water" },
      },
      {
        title: "Watch a USGS gauge",
        description: "Select a USGS gauge on the globe, then choose Add selected in Watchlists to keep it handy for follow-up.",
        action: { label: "Open Watchlists", panel: "watch" },
      },
      connect("Try the San Antonio water report as JSON or copy a prompt for a sourced conditions brief."),
    ],
    apiPath: SAN_ANTONIO_WATER,
    apiLabel: "San Antonio water report example",
    aiPrompt: prompt("Summarize the latest available river stage, reservoir storage and drought class near San Antonio, Texas, and distinguish gauge readings from area-wide drought classifications."),
  },
  logistics: {
    outcome: "Compare crossings and monitor freight volumes.",
    steps: [
      {
        title: "Read freight volumes",
        description: "Open Signals to compare truck crossings and container volumes, with the reporting period visible for each figure.",
        action: { label: "Open Signals", panel: "signals" },
      },
      {
        title: "Rank border crossings",
        description: "Use the starter screen to rank crossings by reported truck volume and export the results for review.",
        action: { label: "Open crossing screener", panel: "screen" },
      },
      connect("Use the data catalog to identify freight sources for an operations brief."),
    ],
    apiPath: PUBLIC_CATALOG,
    apiLabel: "Public data catalog example",
    aiPrompt: prompt("Compare the latest published monthly inbound truck crossings at Laredo and El Paso, Texas, using the same month and direction where available."),
  },
  banking: {
    outcome: "Review local jobs, wages and federal obligations.",
    steps: [
      {
        title: "Read a local market",
        description: "Use the market report to check covered jobs and wages in the county under the reticle.",
        action: { label: "Open market report", panel: "market" },
      },
      {
        title: "Inspect federal obligations",
        description: "Find Federal spending in Layers and select a county to examine award families and their reporting basis.",
        action: { label: "Open Layers", panel: "layers" },
      },
      connect("Try the Travis County industry mix example to start a sourced local economy brief."),
    ],
    apiPath: TRAVIS_SECTORS,
    apiLabel: "Travis County industry mix example",
    aiPrompt: prompt("Summarize the latest available covered jobs, average weekly wages and federal obligations for Travis County, Texas, keeping the fiscal and employment periods separate."),
  },
  civic: {
    outcome: "Trace jurisdictions and watersheds around a place.",
    steps: [
      {
        title: "Find the boundaries around a place",
        description: "Open the boundary stack to see which jurisdictions, districts and watersheds contain the map's target.",
        action: { label: "Open boundary stack", panel: "strata" },
      },
      {
        title: "Check nearby water records",
        description: "Use the water report to see published gauge readings and drought conditions near the same map target.",
        action: { label: "Open water report", panel: "water" },
      },
      connect("Use the data catalog to check a publisher's coverage before sharing a planning brief."),
    ],
    apiPath: PUBLIC_CATALOG,
    apiLabel: "Public data catalog example",
    aiPrompt: prompt("Identify the county, congressional district and watershed covering downtown Austin, Texas, and give the boundary vintage where available."),
  },
  explorer: {
    outcome: "Explore a place and inspect its sources.",
    steps: [
      {
        title: "See what the map can show",
        description: "Open Layers to see what each feed covers and which records are currently loaded.",
        action: { label: "Open Layers", panel: "layers" },
      },
      {
        title: "Visit a curated place",
        description: "Choose a preset in Explore, then select a map record to see its details and source.",
        action: { label: "Open Explore", panel: "explore" },
      },
      connect("Try a public data example or copy a prompt to keep researching a place."),
    ],
    apiPath: PUBLIC_CATALOG,
    apiLabel: "Public data catalog example",
    aiPrompt: prompt("Summarize two recent public records near San Antonio, Texas, and describe what area or time each data source covers."),
  },
};
