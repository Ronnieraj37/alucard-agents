import Review from "@/components/Review";

export const metadata = { title: "Review and sign · Alucard" };

// /sign/<id>: a short review link (lib/agent/reviewStore.ts). The page loads the calls and checks they hash to the id.
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <Review id={(await params).id} />;
}
