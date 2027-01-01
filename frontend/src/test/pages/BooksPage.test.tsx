import { afterEach, describe, expect, it } from "vitest";
import { act, fireEvent } from "@testing-library/react";
import BooksPage from "../../pages/DiscBooksPage";
import { expectRendered, renderPage, resetPageEnv, type Viewport } from "../render";
import { booksRoutes } from "../fixtures/books";

afterEach(resetPageEnv);

// As App.tsx mounts it for Missing and Hidden Books.
describe.each<Viewport>(["desktop", "phone"])("Books page (%s)", (viewport) => {
  it("ignores a persisted format when Missing hides the format tabs", async () => {
    sessionStorage.setItem("cl_bp_Missing_fmt", JSON.stringify("audiobook"));
    const r = await renderPage(
      <BooksPage title="Missing" apiPath="/discovery/missing" showFormatTabs={false} />,
      { viewport, routes: booksRoutes },
    );
    expect(r.container.textContent).not.toContain("audiobooks");
    if (viewport === "desktop") {
      expect(r.getByText(/4\s+books/).textContent).toContain("books");
    } else {
      expect(r.getByText("4 total").textContent).toBe("4 total");
    }
  });

  it("Missing", async () => {
    const r = await renderPage(<BooksPage title="Missing" apiPath="/discovery/missing" />, { viewport, routes: booksRoutes });
    expectRendered(r, "The Glass Orchard", "Rootbound", "The Moth Sermon");
  });

  it("Hidden Books with the owned filter", async () => {
    const r = await renderPage(
      <BooksPage title="Hidden Books" apiPath="/discovery/books/hidden" showOwnedFilter />,
      { viewport, routes: booksRoutes },
    );
    expectRendered(r, "Ninefold Tide");
  });
});

describe.each<Viewport>(["desktop", "phone"])("Hidden Books tabs (%s)", (viewport) => {
  it("the Filtered tab with its reason chips", async () => {
    const r = await renderPage(
      <BooksPage title="Hidden Books" apiPath="/discovery/books/hidden" showOwnedFilter />,
      { viewport, routes: booksRoutes },
    );
    act(() => { fireEvent.click(r.getAllByText(/Filtered/)[0]); });
    await r.settle();
    expectRendered(r, "Orchard Cycle Books 1-3", "Box set");
  });
});
