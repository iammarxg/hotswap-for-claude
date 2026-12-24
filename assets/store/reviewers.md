Source: the package is the folder "extension" of the tag with the same version at https://github.com/iammarxg/hotswap-for-claude. It is plain JavaScript without a build step, minified code or libraries.

To test: sign in at claude.ai, open the popup, press "Save this account", then add a second account. Switching replaces the local claude.ai cookies with the saved ones; the server logout is never called.

Cookies: saved sign-ins stay in storage.local and go to claude.ai only. To read the usage of an account that is not active, a session rule of declarativeNetRequest puts that account's cookies on this one request, and webRequest (observing only) picks up renewed cookies.

Data: nothing is sent anywhere by default. When a person connects an AI service, HotSwap asks for its address and for the data types websiteContent and personalCommunications; the chat is sent when they press the button. When they connect an alert service, it asks for personallyIdentifyingInfo, because an alert holds the name they gave the account. Disconnecting gives the permissions back.
