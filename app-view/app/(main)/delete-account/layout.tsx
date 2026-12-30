import { Article } from "@/components/article/article";

export default function DeleteAccountPageLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <Article>{children}</Article>;
}
