/** Force a generated page to use the canonical nav and footer.
 *
 *  Pure string/regex work — no DOM APIs — so this runs on the server as well
 *  as in the browser. It lives here (rather than inside the project page) so
 *  /api/generate-page can apply the same enforcement before it persists a
 *  page, guaranteeing what is saved matches what the client renders.
 */
export function replaceNavFooterInHtml(
  pageHtml: string,
  newNav: string,
  newFooter: string,
  oldNav: string,
  oldFooter: string
): string {
  let updated = pageHtml
  if (oldNav && pageHtml.includes(oldNav)) {
    updated = updated.replace(oldNav, newNav)
  } else {
    const navRegex = /<header[\s\S]*?<\/header>/i
    const altNavRegex = /<nav[\s\S]*?<\/nav>/i
    if (navRegex.test(updated)) updated = updated.replace(navRegex, newNav)
    else if (altNavRegex.test(updated)) updated = updated.replace(altNavRegex, newNav)
  }
  if (oldFooter && pageHtml.includes(oldFooter)) {
    updated = updated.replace(oldFooter, newFooter)
  } else {
    const footerRegex = /<footer[\s\S]*?<\/footer>/i
    if (footerRegex.test(updated)) updated = updated.replace(footerRegex, newFooter)
  }
  return updated
}
