/** Is the built showcase alive? `open(path)` goes to a page of it. */
export async function check({ page, open }) {
  await open("/")
  await page.getByRole("heading", { level: 1 }).first().waitFor()
  await open("/demo/items/")
  await page.getByRole("heading", { name: "Items", level: 1 }).waitFor()
}
