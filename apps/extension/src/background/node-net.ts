// The two functions of node:net that @swf2es/player-hosts/addresses uses, for hosts as a URL has them.
export const isIPv4 = (text: string) =>
  /^\d{1,3}(\.\d{1,3}){3}$/.test(text) && text.split(".").every((part) => Number(part) < 256);

export const isIPv6 = (text: string) => text.includes(":") && URL.canParse(`http://[${text}]/`);
