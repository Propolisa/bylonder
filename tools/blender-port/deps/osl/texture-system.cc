/* port-override: OSL reads textures through OpenImageIO's texture system where a renderer has none of its own. Cycles
 * has (kernel/osl/services.cpp), so the page does not get OpenImageIO's: every lookup of its here fails. */
#include <OpenImageIO/texture.h>

OIIO_NAMESPACE_BEGIN

std::shared_ptr<TextureSystem> TextureSystem::create(bool, std::shared_ptr<ImageCache>)
{
  return {};
}
bool TextureSystem::attribute(string_view, TypeDesc, const void *)
{
  return false;
}
TextureSystem::Perthread *TextureSystem::get_perthread_info(Perthread *)
{
  return nullptr;
}
TextureSystem::TextureHandle *TextureSystem::get_texture_handle(ustring, Perthread *, const TextureOpt *)
{
  return nullptr;
}
bool TextureSystem::good(TextureHandle *)
{
  return false;
}
bool TextureSystem::is_udim(TextureHandle *)
{
  return false;
}
TextureSystem::TextureHandle *TextureSystem::resolve_udim(TextureHandle *, Perthread *, float, float)
{
  return nullptr;
}
bool TextureSystem::texture(TextureHandle *, Perthread *, TextureOpt &, float, float, float, float, float, float, int, float *, float *, float *)
{
  return false;
}
bool TextureSystem::texture3d(TextureHandle *, Perthread *, TextureOpt &, V3fParam, V3fParam, V3fParam, V3fParam, int, float *, float *, float *, float *)
{
  return false;
}
bool TextureSystem::environment(TextureHandle *, Perthread *, TextureOpt &, V3fParam, V3fParam, V3fParam, int, float *, float *, float *)
{
  return false;
}
bool TextureSystem::get_texture_info(TextureHandle *, Perthread *, int, ustring, TypeDesc, void *)
{
  return false;
}
std::string TextureSystem::geterror(bool) const
{
  return "Cycles reads the textures";
}

OIIO_NAMESPACE_END
