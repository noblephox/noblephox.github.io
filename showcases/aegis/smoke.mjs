/** The panel shows its made-up server, on a list and on a page of one user. */
export async function check({ page, open }) {
  await open("/")
  await page.getByText("Server Root CA").waitFor()
  await open("/users/")
  await page.getByText("mira").first().waitFor()
  await open("/users/mira/")
  await page.getByRole("heading", { name: "mira", level: 1 }).waitFor()
}
