import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Text,
} from "react-email";

export const PASSWORD_EMAIL_SUBJECT = "Set your Fairback password";

// Email apps don't know our theme, so these are its light colours.
const colors = {
  background: "#fbfaf8",
  card: "#ffffff",
  border: "#e4e0d8",
  text: "#1c1917",
  muted: "#5f5a54",
  primary: "#0c5f6b",
};

/** For a new team member, and for someone who forgot their password. */
export const PasswordEmail = ({ link }: { link: string }) => (
  <Html lang="en">
    <Head />
    <Preview>The link works once, for 1 hour.</Preview>
    <Body
      style={{
        backgroundColor: colors.background,
        color: colors.text,
        fontFamily: "Helvetica, Arial, sans-serif",
        padding: "32px 16px",
      }}
    >
      <Container
        style={{
          backgroundColor: colors.card,
          border: `1px solid ${colors.border}`,
          borderRadius: 10,
          maxWidth: 480,
          padding: 24,
        }}
      >
        <Heading as="h1" style={{ fontSize: 24, margin: "0 0 8px" }}>
          Set your password
        </Heading>
        <Text style={{ fontSize: 14, margin: "0 0 24px" }}>
          Open this link to set a password for your Fairback account. It works
          once, for 1 hour.
        </Text>
        <Button
          href={link}
          style={{
            backgroundColor: colors.primary,
            borderRadius: 8,
            color: "#ffffff",
            fontSize: 14,
            fontWeight: 600,
            padding: "10px 16px",
          }}
        >
          Set password
        </Button>
        <Text style={{ color: colors.muted, fontSize: 12, margin: "24px 0 0" }}>
          Didn&apos;t ask for this? You can ignore this email. Your password
          stays the same.
        </Text>
      </Container>
    </Body>
  </Html>
);
