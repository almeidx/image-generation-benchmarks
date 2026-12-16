set +e
img=baselines/takumi/shapes.png
size=$(stat -c %s "$img")
echo "== PUT plain markdown"
gh api --method PUT "repos/$GITHUB_REPOSITORY/pulls/$PR/artifacts/debug-$NAME" \
  -f type=generic -f commit_oid="$SHA" -f body="plain markdown from $NAME" -i 2>&1 | grep -E "^HTTP|^\{" | cut -c1-400
echo "== reserve"
gh api --method POST "repositories/$REPO_ID/pulls/$PR/artifacts/attachment-uploads" \
  -f name=shapes.png -F size="$size" -f content_type=image/png -i > /tmp/reserve.txt 2>&1
grep -E "^HTTP|^\{|^gh:" /tmp/reserve.txt | sed -e 's/"upload_token":"[^"]*"/"upload_token":"<redacted>"/' | cut -c1-400
token=$(grep -E '^\{' /tmp/reserve.txt | jq -r '.upload_token // empty' 2>/dev/null)
echo "== upload (token length ${#token})"
curl -sS -i -X POST \
  -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/octet-stream" --data-binary "@$img" \
  "https://uploads.github.com/user-attachments/assets?name=shapes.png&content_type=image/png&repository_id=$REPO_ID&upload_token=$token" 2>&1 | grep -iE "^HTTP|^\{|^curl" | cut -c1-400
