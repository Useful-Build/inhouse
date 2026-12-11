// The one place the connect dialog leaves the app: to the tool's own sign-in page, whose host the step named first. A seam
// so a test can see where it goes without navigating.
export const leaveFor = (url: string): void => { location.assign(url) }
