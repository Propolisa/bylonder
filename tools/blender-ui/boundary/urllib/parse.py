# Python's urllib.parse, the parts Blender's scripts use, over the browser's encoding.
from collections import namedtuple

ParseResult = namedtuple('ParseResult', 'scheme netloc path params query fragment')


def quote(text, safe='/'):
    """Text percent-encoded, but letters, digits, _.-~ and `safe`."""
    __pragma__('js', '{}', '''return String (text).replace (/[^A-Za-z0-9_.~-]/gu, (c) => (safe.includes (c) ? c : c.length > 1 || c > '\\x7f' ? encodeURIComponent (c) : '%' + c.charCodeAt (0).toString (16).toUpperCase ().padStart (2, '0')));''')


def unquote(text):
    __pragma__('js', '{}', 'try { return decodeURIComponent (text); } catch { return text; }')


def quote_plus(text, safe=''):
    return quote(text, safe + ' ').replace(' ', '+')


def urlencode(query, doseq=False, quote_via=quote_plus):
    pairs = query.items() if hasattr(query, 'items') else query
    return '&'.join([quote_plus(str(key)) + '=' + quote_plus(str(value)) for key, value in pairs])


def parse_qsl(query):
    pairs = [pair.partition('=') for pair in query.split('&') if pair]
    return [(unquote(key.replace('+', ' ')), unquote(value.replace('+', ' '))) for key, _, value in pairs]


def parse_qs(query):
    out = {}
    for key, value in parse_qsl(query):
        out.setdefault(key, []).append(value)
    return out


def urlparse(url):
    rest, _, fragment = url.partition('#')
    rest, _, query = rest.partition('?')
    scheme, found, after = rest.partition(':')
    if not found or not scheme.isalnum():
        scheme, after = '', rest
    netloc, path = '', after
    if after.startswith('//'):
        netloc, slash, path = after[2:].partition('/')
        path = slash + path
    return ParseResult(scheme.lower(), netloc, path, '', query, fragment)


urlsplit = urlparse


def urlunparse(parts):
    scheme, netloc, path, _params, query, fragment = [parts[i] for i in range(6)]
    return ((scheme + ':' if scheme else '') + ('//' + netloc if netloc else '') + path
            + ('?' + query if query else '') + ('#' + fragment if fragment else ''))


urlunsplit = urlunparse
