import { SubmitButton } from "@/components/forms/submit-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";

export type SignOutEverywhereCardProps = {
  /** `signOutAction` from the auth feature. The hidden `scope=global` field ends every session. */
  signOutAction: (formData: FormData) => Promise<void>;
};

/** Ends the sessions on every device, this one included, and goes to the sign-in page. */
export function SignOutEverywhereCard({ signOutAction }: SignOutEverywhereCardProps) {
  return (
    <Card>
      <form action={signOutAction}>
        <input type="hidden" name="scope" value="global" />
        <CardHeader>
          <CardTitle as="h2">Sign out everywhere</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted">
            Ends your sessions on every browser and device, including this one. Use it when a device
            is lost or you signed in on a shared computer. You will need to sign in again.
          </p>
        </CardContent>
        <CardFooter>
          <SubmitButton variant="secondary">Sign out everywhere</SubmitButton>
        </CardFooter>
      </form>
    </Card>
  );
}

/** Says plainly that two-factor authentication does not exist yet. No control is shown. */
export function TwoFactorNotice() {
  return (
    <Card>
      <CardHeader className="items-center">
        <CardTitle as="h2">Two-factor authentication</CardTitle>
        <Badge>Not available yet</Badge>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted">
          Two-factor authentication is not available in SocialFlow AI yet, so your account is protected
          by your password alone. It is planned for a later release; until then, use a long password
          that you do not use anywhere else.
        </p>
      </CardContent>
    </Card>
  );
}
