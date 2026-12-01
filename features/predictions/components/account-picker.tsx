import { FilterBar } from "@/components/shared/filter-bar";
import { platformName } from "@/components/shared/platform-icon";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { routes } from "@/lib/constants/routes";

import type { PredictionAccountDto } from "../types";

export type AccountPickerProps = {
  workspaceSlug: string;
  accounts: readonly PredictionAccountDto[];
  selectedId: string;
};

/**
 * Chooses the account the page is about. A plain GET form (`?account=<id>`): it works
 * without JavaScript and with the keyboard, and the choice is in the address.
 */
export function AccountPicker({ workspaceSlug, accounts, selectedId }: AccountPickerProps) {
  return (
    <form method="get" action={routes.workspace(workspaceSlug).predictions()}>
      <FilterBar label="Choose an account">
        <Field label="Account" className="min-w-56">
          <Select name="account" defaultValue={selectedId}>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.displayName} ({platformName(account.platform)})
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" variant="primary">
          Show
        </Button>
      </FilterBar>
    </form>
  );
}
