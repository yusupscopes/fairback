import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@workspace/ui/components/alert";

export const Problem = ({ title, text }: { title: string; text: string }) => (
  <Alert variant="destructive">
    <AlertTitle>{title}</AlertTitle>
    <AlertDescription className="text-[13px]">{text}</AlertDescription>
  </Alert>
);
