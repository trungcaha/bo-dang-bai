// STUB for '@prisma/client'. Providers only use `Integration` as a type
// (the channel row Postiz keeps in its database). The Bo dang bai has no
// database: MUSE sends the fields it stores per channel with each request.
export interface Integration {
  id: string;
  internalId: string;
  organizationId?: string;
  name: string;
  picture?: string | null;
  providerIdentifier: string;
  type?: string;
  token: string;
  refreshToken?: string | null;
  profile?: string | null;
  customInstanceDetails?: string | null;
  additionalSettings?: string | null;
  [key: string]: any;
}
