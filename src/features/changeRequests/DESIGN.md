# Change requests

An agent using the Harper Fabric MCP connector can't make a billed change: the connector directory refuses
connectors that move money. So central-manager stores the change as a `ClusterChangeRequest`
(central-manager#1315) and hands the person a link to `#/<organizationId>/change-requests/<id>`. This page shows
the change and its price, takes the approval and the payment, and tells the person they can go back to their agent,
which reads the outcome from central-manager.

- **The link carries the id and nothing else.** The page shows nothing about the change until central-manager
  answers for that id, so a crafted link can't put a price or a plan in front of anyone. The path is in
  [`stableRoutes.ts`](../../router/stableRoutes.ts): agents' answers already hold these links.
- **Not found covers three cases.** Central-manager answers 404 for an unknown id and for another account's
  request alike, since the MCP spec binds a URL elicitation to the person who started it. Studio adds a malformed
  id (never sent, so a link can't steer the request path) and a request whose `organizationId` isn't the link's:
  the page sits under the link's organization, and its billing form would add a card there.
- **The client reads the body defensively** ([`clusterChangeRequest.ts`](clusterChangeRequest.ts)). #1315 names
  the fields but not their JSON, so a missing optional field hides its line; a body without a known `kind` and
  `status`, or for another id, is an error with a retry, never half a change.
- **Approving runs the change inside the request**, as the cluster form's own save does, so it has no timeout.
  Central-manager makes a repeated approve answer the first outcome, which is what makes a retry after a lost
  answer safe. After any failure the page reads the request again, so it always shows where it stands; the click's
  own failure is said inline, never as a toast. 402, 404 and 409 are answers and aren't reported to RUM.
- **Approving a billed change names the price on screen** (`expectedMonthlyUsd`), so central-manager charges only
  what the person saw: if the price changed since, it answers 409, and the re-read shows the new one. A free change
  and a contracted rate name none. A billed change central-manager can't price (`monthlyUsd: null`) can't be
  approved, so Approve stays off.
- **A payment method** comes from central-manager's `hasPaymentMethod` or the organization's card on file
  (`cardOnFile`), whichever says yes: the organization is fresher right after a card is added here. Approving
  runs central-manager's billing check again either way. The page shows the card form when the change is priced, when
  central-manager says approving needs a card, or when the last approval answered 402; an admin adds one inline with the
  billing page's own form, and anyone else is told to ask an admin. The form starts every Stripe redirect by forgetting
  any return note, so only this page's own redirect comes back here. A contracted rate (`price.contractedRate`,
  which central-manager sends for an enterprise organization) needs none.
- **A refused approval leaves the request pending.** Central-manager keeps why in `error` and its status in
  `errorStatus`, and the person can approve again; `FAILED` is final.
- **A bank redirect comes back here.** Stripe returns to the billing confirm page, so the page notes itself in
  session storage just before Stripe may leave ([`paymentReturn.ts`](paymentReturn.ts)), and the confirm page
  goes back to it. Opening the page forgets any note, so Back from a bank's page leaves nothing behind.
- **Polling:** every 2 s while central-manager reports `APPLYING`, every 30 s while pending (another tab may
  decide it) or once central-manager says the outcome isn't known yet (`outcomeUnknown`, over 30 minutes), never
  once it has ended. A pending request turns expired on screen when its `expiresAt` passes, and
  the page reads it again then.
- **Sign-in:** the dashboard guard sends a signed-out visitor to `/sign-in?redirect=<the link>`, and every
  sign-in flow follows an in-app target, including across emailed verify and reset links (#2125, #2130, #2138).
  [`changeRequestLinkSignIn.test.ts`](../../router/__tests__/changeRequestLinkSignIn.test.ts) runs it through the
  real route tree.
