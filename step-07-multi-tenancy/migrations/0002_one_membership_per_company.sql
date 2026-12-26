-- Better Auth doesn't stop two membership rows for the same person and company,
-- for example when two invitations are accepted at the same moment. The server
-- would then read one of two roles, and removing one row would leave the other.
create unique index "member_userId_organizationId_uidx" on "member" ("userId", "organizationId");
