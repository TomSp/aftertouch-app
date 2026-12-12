#!/bin/sh


USERNAME=$(secret-tool lookup keypassXC ~/kee/TomsKee.kdbx |  keepassxc-cli show -s ~/kee/TomsKee.kdbx 'DSS digitalstrom' -a 'UserName'  2>/dev/null)
PASSWD=$(secret-tool lookup keypassXC ~/kee/TomsKee.kdbx |  keepassxc-cli show -s ~/kee/TomsKee.kdbx 'DSS digitalstrom' -a 'Password'  2>/dev/null)

TOKEN=$(curl -s --insecure "https://192.168.1.3:8080/json/system/login?user=${USERNAME}&password=${PASSWD}" | jq -r '.result.token'); 
echo $TOKEN

APPTOKEN=7cf6759bfa25713374c3a31fdef2dee5492598fa8465033397156cbe08f8cb61

curl -s --insecure "https://192.168.1.3:8080/json/property/remove?path=/system/security/applicationTokens/pending/${APPTOKEN}&token=${TOKEN}"





