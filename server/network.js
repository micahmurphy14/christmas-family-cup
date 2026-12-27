import os from "node:os";

const SKIP_IFACE = /docker|veth|br-|virbr|vmnet|vbox|wsl|vethernet|hyper-v|tun|tap|utun|wg|vpn|tailscale|zt|hamachi|npcap|bluetooth|awdl|llw|cni|flannel|kube/i;

function ipv4Family(family) {
  return family === "IPv4" || family === 4;
}

export function lanRank(address) {
  if (!address || address.startsWith("127.") || address.startsWith("169.254.")) return 0;
  if (address.startsWith("192.168.")) return 1;
  if (address.startsWith("10.")) return 2;
  const match = address.match(/^172\.(\d+)\./);
  if (match) {
    const second = Number(match[1]);
    if (second >= 16 && second <= 31) return 3;
  }
  return 4;
}

export function listLanAddresses(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    if (SKIP_IFACE.test(name)) continue;
    for (const entry of entries || []) {
      if (!ipv4Family(entry.family) || entry.internal) continue;
      const rank = lanRank(entry.address);
      if (!rank) continue;
      found.push({
        name,
        address: entry.address,
        rank,
        privateLan: rank <= 3,
      });
    }
  }
  found.sort((a, b) => a.rank - b.rank || a.address.localeCompare(b.address) || a.name.localeCompare(b.name));
  const privateOnly = found.filter((item) => item.privateLan);
  return privateOnly.length ? privateOnly : found;
}

export function networkInfo(port, interfaces) {
  const addresses = listLanAddresses(interfaces);
  const preferred = addresses[0] || null;
  return {
    port,
    addresses,
    preferredAddress: preferred ? preferred.address : null,
    preferredInterface: preferred ? preferred.name : null,
    joinHost: preferred ? preferred.address : "localhost",
  };
}
