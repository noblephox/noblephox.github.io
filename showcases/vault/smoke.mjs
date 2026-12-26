/** Any passphrase opens the vault, and its made-up entries are there. */
export async function check({ page, open }) {
  await open("/credentials/")
  await page.getByRole("button", { name: "Unlock vault" }).click()
  await page.getByText("sam-rivera").first().waitFor()
  await page.getByRole("link", { name: "Authenticator" }).first().click()
  await page.getByText("Company VPN").first().waitFor()
}
