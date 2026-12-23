import NotFoundFrame from "@/components/hud/NotFoundFrame";

/** What /city is in a build without Drop in: nothing, like any other address that is not there. */
export default function DropNotFound() {
  return (
    <>
      <title>Not found · Embedding Atlas</title>
      <NotFoundFrame />
    </>
  );
}
