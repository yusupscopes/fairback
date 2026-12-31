import { listApiKeys } from "@workspace/core";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import type { Metadata } from "next";
import { ListEmpty } from "@/components/list-empty";
import {
  ListBox,
  Mono,
  PageHeader,
  PhoneRow,
  PhoneRows,
} from "@/components/page";
import { StatusBadge } from "@/components/status-badge";
import { Time } from "@/components/time";
import { getServer } from "@/lib/server";
import { requireUser } from "@/lib/session";
import { CreateApiKey } from "./create-api-key";
import { RevokeApiKey } from "./revoke-api-key";

export const metadata: Metadata = { title: "API keys · Fairback" };

export default async function ApiKeysPage() {
  await requireUser();
  const { core } = await getServer();
  const keys = await listApiKeys(core.db);
  return (
    <>
      <PageHeader title="API keys" action={<CreateApiKey />}>
        Your backend uses a key to call the Fairback API. Each key can make 100
        requests a minute.
      </PageHeader>
      {keys.length === 0 ? (
        <ListEmpty title="No API keys yet">
          Create one, and give it to the app that takes your payments.
        </ListEmpty>
      ) : (
        <ListBox>
          <Table className="max-md:hidden">
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Key</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Created</TableHead>
                <TableHead className="text-right">Last used</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key) => (
                <TableRow key={key.id}>
                  <TableCell className="max-w-60 truncate" title={key.name}>
                    {key.name}
                  </TableCell>
                  <TableCell>
                    <Mono>fb_test_…{key.lastFour}</Mono>
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      apiKey={key.revokedAt ? "revoked" : "active"}
                    />
                  </TableCell>
                  <TableCell className="text-right text-[13px]">
                    <Time value={key.createdAt} format="date" />
                  </TableCell>
                  <TableCell className="text-right text-[13px]">
                    {key.lastUsedAt ? (
                      <Time value={key.lastUsedAt} format="ago" />
                    ) : (
                      "Never"
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {!key.revokedAt && (
                      <RevokeApiKey id={key.id} name={key.name} />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <PhoneRows>
            {keys.map((key) => (
              <PhoneRow
                key={key.id}
                title={<span className="truncate">{key.name}</span>}
                detail={
                  <>
                    <span className="font-mono">fb_test_…{key.lastFour}</span>
                    {" · "}
                    {key.lastUsedAt ? (
                      <Time value={key.lastUsedAt} format="ago" />
                    ) : (
                      "Never used"
                    )}
                  </>
                }
                value={
                  <StatusBadge apiKey={key.revokedAt ? "revoked" : "active"} />
                }
                status={
                  !key.revokedAt && <RevokeApiKey id={key.id} name={key.name} />
                }
              />
            ))}
          </PhoneRows>
        </ListBox>
      )}
    </>
  );
}
