/** The one value the Elemental stack needs from you: the public IPv4 address you push from, as a /32. */
export const PUBLIC_IP_CONTEXT = 'myPublicIp';

const OCTET = '(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])';
const CIDR_32 = new RegExp(`^${OCTET}(\\.${OCTET}){3}/32$`);

/** Returns the value if it is an IPv4 /32 CIDR such as 203.0.113.10/32, and throws otherwise. */
export function parsePublicIp(value: unknown): string {
  if (typeof value === 'string' && CIDR_32.test(value)) return value;
  throw new Error(
    `CDK context ${PUBLIC_IP_CONTEXT} must be your public IPv4 address as a /32, for example ` +
      `-c ${PUBLIC_IP_CONTEXT}=203.0.113.10/32 (got ${value === undefined ? 'nothing' : JSON.stringify(value)})`,
  );
}
