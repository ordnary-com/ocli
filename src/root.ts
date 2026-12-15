import { authCommands } from "./commands/auth";
import { projectCommands } from "./commands/project";
import { sites } from "./commands/sites";
import { runtimes } from "./commands/runtimes";
import { serverlite } from "./commands/serverlite";
import { storage } from "./commands/storage";
import { halyard } from "./commands/halyard";
import { interconnect } from "./commands/interconnect";
import { tunnels } from "./commands/tunnels";
import { netway } from "./commands/netway";
import { platformCommands } from "./commands/platform";
import { hoist } from "./commands/fun";
import { completion } from "./complete";
import { mcp } from "./mcp";
import type { Group } from "./command";

export const root: Group = {
  name: "ocli",
  summary: "The Ordnary Cloud CLI. Manage Sites, Runtimes, Serverlite, Object Storage, Halyard, Interconnect and Netway from your terminal.",
  commands: [...authCommands, ...projectCommands, sites, runtimes, serverlite, storage, halyard, interconnect, tunnels, netway, ...platformCommands, completion, mcp, hoist],
};
