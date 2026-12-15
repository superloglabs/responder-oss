import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";
import { adminClient, magicLinkClient, organizationClient } from "better-auth/client/plugins";
import {
  adminAc as superuserAc,
  userAc,
} from "better-auth/plugins/admin/access";
import {
  adminAc,
  memberAc,
} from "better-auth/plugins/organization/access";

export const authClient = createAuthClient({
  plugins: [
    adminClient({
      roles: {
        superuser: superuserAc,
        user: userAc,
      },
    }),
    organizationClient({
      roles: {
        admin: adminAc,
        member: memberAc,
      },
    }),
    // On the MCP OAuth page, sends the signed authorization request with
    // sign-in so the server can continue the flow afterwards.
    oauthProviderClient(),
    // Sign-in by emailed link, for existing accounts.
    magicLinkClient(),
  ],
});
