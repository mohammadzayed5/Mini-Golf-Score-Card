import { Article } from "@/components/article/article";

export default function ConnectPageLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <Article>{children}</Article>;
}
